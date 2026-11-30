import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:net';
import {
  mkdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chromium } from 'playwright-core';

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const desktopRequire = createRequire(
  path.join(repositoryRoot, 'apps', 'desktop', 'package.json'),
);
const electronExecutable = desktopRequire('electron');
const artifactDirectory = path.join(repositoryRoot, 'artifacts');

const rounds = Number(
  process.argv.includes('--rounds')
    ? process.argv[process.argv.indexOf('--rounds') + 1]
    : 5,
);
const jsonOnly = process.argv.includes('--json-only');

if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) {
  throw new Error('--rounds must be an integer between 1 and 20');
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('failed to acquire a loopback port'));
        return;
      }
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(address.port);
        }
      });
    });
  });
}

async function waitForCdp(port) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        return;
      }
    } catch {
      // Continue waiting while Electron starts.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Electron CDP endpoint did not become ready');
}

async function processTreeMetrics(rootPid) {
  const command = `
    $processes = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, WorkingSetSize)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add(${rootPid})
    do {
      $added = $false
      foreach ($process in $processes) {
        if ($ids.Contains([int]$process.ParentProcessId) -and -not $ids.Contains([int]$process.ProcessId)) {
          [void]$ids.Add([int]$process.ProcessId)
          $added = $true
        }
      }
    } while ($added)
    $before = @{}
    foreach ($id in $ids) {
      $candidate = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($null -ne $candidate) {
        $before[$id] = $candidate.TotalProcessorTime.TotalMilliseconds
      }
    }
    Start-Sleep -Milliseconds 1000
    $cpuMs = 0
    $rssBytes = 0
    foreach ($id in $ids) {
      $candidate = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($null -ne $candidate) {
        $rssBytes += $candidate.WorkingSet64
        if ($before.ContainsKey($id)) {
          $cpuMs += $candidate.TotalProcessorTime.TotalMilliseconds - $before[$id]
        }
      }
    }
    @{
      rssMb = [math]::Round($rssBytes / 1MB, 2)
      cpuPercent = [math]::Round(($cpuMs / (1000 * [Environment]::ProcessorCount)) * 100, 2)
    } | ConvertTo-Json -Compress
  `;
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-Command', command],
    { timeout: 5_000 },
  );
  return JSON.parse(stdout.trim());
}

async function stopElectron(electronProcess) {
  if (electronProcess.exitCode !== null) {
    return;
  }

  const gracefulExit = new Promise((resolve) => {
    const timer = setTimeout(resolve, 5_000);
    electronProcess.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await gracefulExit;

  if (electronProcess.exitCode === null) {
    if (process.platform === 'win32' && electronProcess.pid) {
      await execFileAsync(
        'taskkill.exe',
        ['/PID', String(electronProcess.pid), '/T', '/F'],
        { timeout: 5_000 },
      ).catch(() => undefined);
    } else {
      electronProcess.kill();
    }
    if (electronProcess.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        electronProcess.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

async function removeMeasurementDirectory(directory) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'EBUSY' ||
        attempt === 19
      ) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function runRound(index, measurementRoot) {
  const port = await findFreePort();
  const userDataRoot = path.join(measurementRoot, `round-${index + 1}`);
  await mkdir(userDataRoot, { recursive: true });

  const electronProcess = spawn(
    electronExecutable,
    [`--remote-debugging-port=${port}`, 'apps/desktop'],
    {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        MADH_USER_DATA_DIR: userDataRoot,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let stderr = '';
  electronProcess.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const startedAt = Date.now();
  let browser;
  try {
    await waitForCdp(port);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = browser.contexts()[0];
    if (!context) {
      throw new Error('Electron did not expose a browser context');
    }
    const page = context.pages()[0] ?? (await context.waitForEvent('page'));
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.waitForSelector('.connection-live', { timeout: 20_000 });
    const startupMs = Date.now() - startedAt;
    const processTree = await processTreeMetrics(electronProcess.pid);
    const healthLatencyMs = await page.evaluate(async () => {
      const start = performance.now();
      const response = await fetch('/api/v1/health');
      if (!response.ok) {
        throw new Error(`health failed with ${response.status}`);
      }
      await response.json();
      return performance.now() - start;
    });

    const eventSelector = '.event-list li';
    const before = await page.locator(eventSelector).count();
    const eventStartedAt = Date.now();
    await page.getByTestId('diagnostic-ping').click();
    await page.waitForFunction(
      ({ selector, count }) =>
        document.querySelectorAll(selector).length > count,
      { selector: eventSelector, count: before },
      { timeout: 10_000 },
    );
    const eventLatencyMs = Date.now() - eventStartedAt;
    if (pageErrors.length > 0) {
      throw new Error(`renderer errors: ${pageErrors.join('; ')}`);
    }

    if (index === 0) {
      await page.screenshot({
        path: path.join(artifactDirectory, 's1-measurement-desktop.png'),
        fullPage: true,
      });
    }

    await page.close();
    await stopElectron(electronProcess);

    const databasePath = path.join(
      userDataRoot,
      'runtime',
      'madh.db',
    );
    const database = await stat(databasePath);

    return {
      timestamp: new Date().toISOString(),
      startupMs,
      idleRssMb: processTree.rssMb,
      idleCpuPercent: processTree.cpuPercent,
      healthLatencyMs: Number(healthLatencyMs.toFixed(2)),
      eventLatencyMs,
      dbBytes: database.size,
    };
  } catch (error) {
    const detail = stderr.trim();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}${
        detail ? `\nElectron stderr:\n${detail}` : ''
      }`,
    );
  } finally {
    await browser?.close().catch(() => undefined);
    await stopElectron(electronProcess);
  }
}

function summarize(samples) {
  const mean = (values) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    rounds: samples.length,
    startupMsMean: Number(mean(samples.map((sample) => sample.startupMs)).toFixed(2)),
    idleRssMbMean: Number(mean(samples.map((sample) => sample.idleRssMb)).toFixed(2)),
    idleRssMbMax: Math.max(...samples.map((sample) => sample.idleRssMb)),
    idleCpuPercentMean: Number(
      mean(samples.map((sample) => sample.idleCpuPercent)).toFixed(2),
    ),
    idleCpuPercentMax: Math.max(
      ...samples.map((sample) => sample.idleCpuPercent),
    ),
    healthLatencyMsMean: Number(
      mean(samples.map((sample) => sample.healthLatencyMs)).toFixed(2),
    ),
    eventLatencyMsMean: Number(
      mean(samples.map((sample) => sample.eventLatencyMs)).toFixed(2),
    ),
    dbBytesMean: Math.round(mean(samples.map((sample) => sample.dbBytes))),
  };
}

await mkdir(artifactDirectory, { recursive: true });
const measurementRoot = path.join(
  repositoryRoot,
  '.cache',
  's1-measure',
  new Date().toISOString().replaceAll(':', '-'),
);
await mkdir(measurementRoot, { recursive: true });

const samples = [];
try {
  for (let index = 0; index < rounds; index += 1) {
    if (!jsonOnly) {
      process.stderr.write(`S1 measurement round ${index + 1}/${rounds}\n`);
    }
    samples.push(await runRound(index, measurementRoot));
  }
} finally {
  await removeMeasurementDirectory(measurementRoot);
}

const output = {
  schemaVersion: '1.0',
  capturedAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
  },
  samples,
  summary: summarize(samples),
};

const jsonPath = path.join(artifactDirectory, 's1-measurements.json');
await writeFile(jsonPath, `${JSON.stringify(output, null, 2)}\n`);

const markdown = `# S1 Measurement Output

Generated: ${output.capturedAt}

| Round | Startup ms | Idle RSS MB | Idle CPU % | Health ms | Event→UI ms | DB bytes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${samples
  .map(
    (sample, index) =>
      `| ${index + 1} | ${sample.startupMs} | ${sample.idleRssMb} | ${sample.idleCpuPercent} | ${sample.healthLatencyMs} | ${sample.eventLatencyMs} | ${sample.dbBytes} |`,
  )
  .join('\n')}

## Mean

- Startup: ${output.summary.startupMsMean} ms
- Idle RSS: ${output.summary.idleRssMbMean} MB (max ${output.summary.idleRssMbMax} MB)
- Idle CPU: ${output.summary.idleCpuPercentMean}% (max ${output.summary.idleCpuPercentMax}%)
- Health latency: ${output.summary.healthLatencyMsMean} ms
- Event-to-UI latency: ${output.summary.eventLatencyMsMean} ms
- Database size: ${output.summary.dbBytesMean} bytes
`;
await writeFile(
  path.join(artifactDirectory, 's1-measurements.md'),
  markdown,
);

if (jsonOnly) {
  process.stdout.write(`${JSON.stringify(output)}\n`);
} else {
  process.stdout.write(`${markdown}\n`);
}
