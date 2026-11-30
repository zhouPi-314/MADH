import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const desktopRequire = createRequire(
  path.join(repositoryRoot, 'apps', 'desktop', 'package.json'),
);
const electronExecutable = desktopRequire('electron');
const artifactDirectory = path.join(repositoryRoot, 'artifacts');
const packagedFlag = process.argv.includes('--packaged');
const executableArgument = process.argv
  .find((argument) => argument.startsWith('--executable-path='))
  ?.slice('--executable-path='.length);
const packaged = packagedFlag || Boolean(executableArgument);
const discoverAgents = process.argv.includes('--discover-agents');
const scanEnvironment = process.argv.includes('--scan-environment');
const seedTaskGraph = process.argv.includes('--seed-task-graph');
const seedCollaboration = process.argv.includes('--seed-collaboration');
const seedDecision = process.argv.includes('--seed-decision');
const seedPlugin = process.argv.includes('--seed-plugin');
const seedBackup = process.argv.includes('--seed-backup');
const requestedTheme = process.argv
  .find((argument) => argument.startsWith('--ui-theme='))
  ?.slice('--ui-theme='.length);
const requestedLocale = process.argv
  .find((argument) => argument.startsWith('--ui-locale='))
  ?.slice('--ui-locale='.length);
if (
  requestedTheme &&
  requestedTheme !== 'light' &&
  requestedTheme !== 'dark'
) {
  throw new Error('--ui-theme must be light or dark');
}
if (
  requestedLocale &&
  requestedLocale !== 'en' &&
  requestedLocale !== 'zh-CN'
) {
  throw new Error('--ui-locale must be en or zh-CN');
}
const uiLabels =
  requestedLocale === 'zh-CN'
    ? {
        startTask: '开始任务',
        running: '运行中',
        sendMessage: '发送消息',
        sendDiagnostic: '发送诊断 Ping',
        scanEnvironment: '扫描开发环境',
        pause: '暂停',
        blocked: '阻塞',
        applyOverride: '应用人工否决',
        baselineFallback: '没有已训练模型，已使用确定性基线。',
        humanOverride: '人工否决',
        runPlugin: '运行受预算控制的插件',
        verifyBackup: '验证',
        restoreBackup: '下次启动时恢复',
        backupVerified: '备份已验证',
        restoreScheduled: '已安排在下次启动时恢复',
      }
    : {
        startTask: 'Start task',
        running: 'Running',
        sendMessage: 'Send message',
        sendDiagnostic: 'Send diagnostic ping',
        scanEnvironment: 'Run environment scan',
        pause: 'Pause',
        blocked: 'blocked',
        applyOverride: 'Apply human override',
        baselineFallback: 'No trained model; deterministic baseline used.',
        humanOverride: 'Human override',
        runPlugin: 'Run budgeted plugin',
        verifyBackup: 'Verify',
        restoreBackup: 'Restore on next launch',
        backupVerified: 'Backup verified',
        restoreScheduled: 'Restore scheduled for next launch',
      };
const screenshotArgument = process.argv.find((argument) =>
  argument.startsWith('--screenshot='),
);
const screenshotName =
  screenshotArgument?.slice('--screenshot='.length) || 's1-desktop.png';
const viewportArgument = process.argv.find((argument) =>
  argument.startsWith('--viewport='),
);
const requestedViewport = viewportArgument
  ? viewportArgument
      .slice('--viewport='.length)
      .split('x')
      .map((value) => Number(value))
  : null;
if (
  requestedViewport &&
  (requestedViewport.length !== 2 ||
    requestedViewport.some(
      (value) => !Number.isInteger(value) || value < 320 || value > 2560,
    ))
) {
  throw new Error('--viewport must use WIDTHxHEIGHT between 320 and 2560');
}
const executable = executableArgument
  ? path.resolve(executableArgument)
  : packaged
    ? path.join(artifactDirectory, 'package', 'win-unpacked', 'MADH.exe')
    : electronExecutable;
const screenshotPath = path.join(
  artifactDirectory,
  screenshotName,
);
const cdpPort = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      reject(new Error('failed to allocate a CDP port'));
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

function listeningAddresses(port) {
  const command = `
    @(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Stop |
      Select-Object -ExpandProperty LocalAddress)
  `;
  const stdout = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', command],
    { encoding: 'utf8' },
  );
  return stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

await mkdir(artifactDirectory, { recursive: true });
await mkdir(path.join(repositoryRoot, '.cache'), { recursive: true });
const providedDataRoot = process.env.MADH_VERIFY_USER_DATA_DIR;
const verificationDataRoot =
  providedDataRoot ??
  (await mkdtemp(path.join(repositoryRoot, '.cache', 's1-ui-')));

const processLog = {
  stdout: '',
  stderr: '',
};
const electronProcess = spawn(
  executable,
  packaged
    ? [`--remote-debugging-port=${cdpPort}`]
    : [`--remote-debugging-port=${cdpPort}`, 'apps/desktop'],
  {
    cwd: packaged ? path.dirname(executable) : repositoryRoot,
    env: {
      ...process.env,
      MADH_USER_DATA_DIR: verificationDataRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
);
electronProcess.stdout.on('data', (chunk) => {
  processLog.stdout += chunk.toString('utf8');
});
electronProcess.stderr.on('data', (chunk) => {
  processLog.stderr += chunk.toString('utf8');
});

async function stopElectron() {
  if (electronProcess.exitCode !== null) return;
  if (process.platform === 'win32' && electronProcess.pid) {
    try {
      execFileSync(
        'taskkill.exe',
        ['/PID', String(electronProcess.pid), '/T', '/F'],
        { stdio: 'ignore', windowsHide: true },
      );
    } catch {
      electronProcess.kill();
    }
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

async function removeVerificationData(directory) {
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

const deadline = Date.now() + 20_000;
while (Date.now() < deadline) {
  try {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
    if (response.ok) {
      break;
    }
  } catch {
    // Electron is still starting.
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

let browser;
try {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const context = browser.contexts()[0];
  if (!context) {
    throw new Error('Electron did not expose a browser context');
  }

  let page = context.pages()[0];
  if (!page) {
    try {
      page = await context.waitForEvent('page', { timeout: 10_000 });
    } catch {
      throw new Error(
        `Electron did not create a page. stdout=${processLog.stdout} stderr=${processLog.stderr}`,
      );
    }
  }

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  await page.waitForSelector('.brand', { timeout: 15_000 });
  await page.waitForSelector('.connection-live', { timeout: 15_000 });

  if (requestedTheme || requestedLocale) {
    await page.evaluate(
      ({ theme, locale }) => {
        if (theme) localStorage.setItem('madh.theme', theme);
        if (locale) localStorage.setItem('madh.locale', locale);
      },
      { theme: requestedTheme ?? null, locale: requestedLocale ?? null },
    );
    await page.reload();
  }

  await page.waitForSelector('.brand', { timeout: 15_000 });
  await page.waitForSelector('.connection-live', { timeout: 15_000 });
  let seededTaskGraph = null;
  let taskInteraction = null;
  let collaborationInteraction = null;
  let decisionInteraction = null;
  let pluginInteraction = null;
  let backupInteraction = null;
  if (seedTaskGraph) {
    seededTaskGraph = await page.evaluate(async ({ workspaceRoot }) => {
      const headers = {
        'content-type': 'application/json',
        'x-madh-request': '1',
      };
      async function request(url, method, body) {
        const response = await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
          throw new Error(`${method} ${url} failed with ${response.status}`);
        }
        return response.json();
      }

      const project = await request('/api/v1/projects', 'POST', {
        name: `000 S4 Verification ${Date.now()}`,
        description: 'Reproducible task graph UI fixture',
        workspaceRoot,
      });
      const prerequisite = await request(
        `/api/v1/projects/${project.id}/tasks`,
        'POST',
        {
          title: 'Persist graph',
          description: 'Create the durable task graph.',
          priority: 'high',
          weight: 5,
          acceptanceGates: [
            {
              id: 'gate.s4-verification',
              name: 'Verification passed',
              kind: 'test',
              status: 'pending',
              evidence: null,
            },
          ],
        },
      );
      const dependent = await request(
        `/api/v1/projects/${project.id}/tasks`,
        'POST',
        {
          title: 'Expose planner',
          description: 'Schedule the verified ready work.',
          priority: 'critical',
          weight: 8,
          acceptanceGates: [
            {
              id: 'gate.planner-verification',
              name: 'Planner review',
              kind: 'review',
              status: 'pending',
              evidence: null,
            },
          ],
        },
      );
      let prerequisiteRevision = prerequisite.revision;
      let dependentRevision = dependent.revision;
      await request(
        `/api/v1/projects/${project.id}/tasks/${dependent.id}/dependencies`,
        'PUT',
        {
          expectedRevision: dependentRevision,
          dependsOnTaskIds: [prerequisite.id],
        },
      );
      dependentRevision += 1;
      for (const status of ['planned', 'ready', 'running', 'review']) {
        await request(
          `/api/v1/projects/${project.id}/tasks/${prerequisite.id}/transition`,
          'POST',
          { expectedRevision: prerequisiteRevision, status },
        );
        prerequisiteRevision += 1;
      }
      await request(
        `/api/v1/projects/${project.id}/tasks/${prerequisite.id}`,
        'PATCH',
        {
          expectedRevision: prerequisiteRevision,
          completion: 1,
          reviewStatus: 'approved',
          acceptanceGates: [
            {
              id: 'gate.s4-verification',
              name: 'Verification passed',
              kind: 'test',
              status: 'passed',
              evidence: 'S4 Electron verification fixture',
            },
          ],
        },
      );
      prerequisiteRevision += 1;
      await request(
        `/api/v1/projects/${project.id}/tasks/${prerequisite.id}/transition`,
        'POST',
        {
          expectedRevision: prerequisiteRevision,
          status: 'completed',
        },
      );
      prerequisiteRevision += 1;
      for (const status of ['planned', 'ready']) {
        await request(
          `/api/v1/projects/${project.id}/tasks/${dependent.id}/transition`,
          'POST',
          { expectedRevision: dependentRevision, status },
        );
        dependentRevision += 1;
      }
      return {
        projectId: project.id,
        prerequisiteId: prerequisite.id,
        dependentId: dependent.id,
      };
    }, { workspaceRoot: repositoryRoot });
    await page.reload();
    await page.waitForSelector('.brand', { timeout: 15_000 });
    await page.waitForSelector('.connection-live', { timeout: 15_000 });
    await page.locator('.task-card').first().waitFor({ timeout: 15_000 });
    const actionableTask = page
      .locator('.task-card')
      .filter({ hasText: 'Expose planner' });
    await actionableTask
      .getByRole('button', { name: uiLabels.startTask })
      .click();
    await actionableTask
      .getByText(uiLabels.running, { exact: true })
      .waitFor({ timeout: 15_000 });
    taskInteraction = 'ready-to-running';
  }
  if (seedCollaboration) {
    if (!seededTaskGraph) {
      throw new Error('--seed-collaboration requires --seed-task-graph');
    }
    const agentsPayload = await page.evaluate(async () =>
      fetch('/api/v1/agents').then((response) => response.json()),
    );
    const firstAgent = agentsPayload.agents?.[0];
    if (firstAgent) {
      await page.evaluate(
        async ({ projectId, taskId, agentId }) => {
          const response = await fetch(
            `/api/v1/projects/${projectId}/handoffs`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-madh-request': '1',
              },
              body: JSON.stringify({
                taskId,
                toAgentId: agentId,
                reason: 'S5 collaboration request for specialist review.',
              }),
            },
          );
          if (!response.ok) {
            throw new Error(`handoff failed with ${response.status}`);
          }
        },
        {
          projectId: seededTaskGraph.projectId,
          taskId: seededTaskGraph.dependentId,
          agentId: firstAgent.id,
        },
      );
    }

    const composer = page.locator('.collaboration-composer textarea');
    await composer.fill('S5 evidence: please review the running task.');
    await page.getByRole('button', { name: uiLabels.sendMessage }).click();
    await page
      .getByText('S5 evidence: please review the running task.', {
        exact: true,
      })
      .waitFor({ timeout: 15_000 });

    collaborationInteraction = {
      userMessage: 'sent',
      handoff: firstAgent?.id ?? 'no-agent',
      pause: 'not-invoked-without-active-executor',
    };
  }
  if (seedDecision) {
    await page.evaluate(async () => {
      const response = await fetch('/api/v1/decisions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify({
          projectId: null,
          taskId: null,
          question: 'S7 Electron decision verification',
          strategy: 'predictive',
          candidates: [
            {
              id: 'candidate.ui-a',
              title: 'UI candidate A',
              description: 'Deterministic local option.',
              evidenceScore: 88,
              risk: 24,
              estimatedCostUsd: null,
              estimatedDurationMs: 60_000,
            },
            {
              id: 'candidate.ui-b',
              title: 'UI candidate B',
              description: 'Human override target.',
              evidenceScore: 76,
              risk: 42,
              estimatedCostUsd: null,
              estimatedDurationMs: 45_000,
            },
          ],
          votes: [],
          constraints: {
            maxRisk: 80,
            maxCostUsd: null,
            maxDurationMs: null,
            votingMaxRounds: 3,
          },
        }),
      });
      if (!response.ok) {
        throw new Error(`decision seed failed with ${response.status}`);
      }
    });
    await page.reload();
    await page.waitForSelector('.brand', { timeout: 15_000 });
    await page.waitForSelector('.connection-live', { timeout: 15_000 });
    const decisionCard = page.locator('.decision-card').filter({
      hasText: 'S7 Electron decision verification',
    });
    await decisionCard.waitFor({ timeout: 15_000 });
    await decisionCard
      .getByText(uiLabels.baselineFallback, {
        exact: true,
      })
      .waitFor({ timeout: 15_000 });
    await decisionCard.locator('select').selectOption('candidate.ui-b');
    await decisionCard.locator('input').fill(
      'Human override verified in Electron.',
    );
    await decisionCard
      .getByRole('button', { name: uiLabels.applyOverride })
      .click();
    await decisionCard.getByText(uiLabels.humanOverride, { exact: false }).waitFor({
      timeout: 15_000,
    });
    decisionInteraction = {
      predictiveFallback: 'visible',
      override: 'candidate.ui-b',
    };
  }
  if (seedPlugin) {
    const pluginId = 'plugin.markdown-report';
    await page.evaluate(async (pluginIdValue) => {
      const headers = {
        'content-type': 'application/json',
        'x-madh-request': '1',
      };
      async function request(url, method, body) {
        const response = await fetch(url, {
          method,
          headers,
          body: JSON.stringify(body ?? {}),
        });
        if (!response.ok) {
          throw new Error(`${method} ${url} failed with ${response.status}`);
        }
      }
      await request(`/api/v1/plugins/${pluginIdValue}/install`, 'POST');
      await request(
        `/api/v1/plugins/${pluginIdValue}/permissions`,
        'POST',
        { permissions: ['report.content'] },
      );
      await request(`/api/v1/plugins/${pluginIdValue}/enable`, 'POST');
    }, pluginId);
    await page.reload();
    await page.waitForSelector('.brand', { timeout: 15_000 });
    await page.waitForSelector('.connection-live', { timeout: 15_000 });
    const pluginCard = page.locator('.ecosystem-card').filter({
      hasText: 'Markdown Report',
    });
    await pluginCard.waitFor({ timeout: 15_000 });
    await pluginCard
      .getByText('enabled', { exact: true })
      .waitFor({ timeout: 15_000 });
    await pluginCard
      .getByRole('button', { name: uiLabels.runPlugin })
      .click();
    await page.locator('.plugin-output').waitFor({ timeout: 15_000 });
    const pluginOutput = await page.locator('.plugin-output').innerText();
    if (!pluginOutput.includes('# MADH report')) {
      throw new Error('plugin output did not contain the configured report title');
    }
    pluginInteraction = {
      status: 'enabled',
      invocation: 'completed',
      outputBounded: pluginOutput.length < 64 * 1024,
    };
  }
  if (seedBackup) {
    await page.evaluate(async () => {
      const response = await fetch('/api/v1/backups', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: '{}',
      });
      if (!response.ok) {
        throw new Error(`backup seed failed with ${response.status}`);
      }
    });
    await page.reload();
    await page.waitForSelector('.brand', { timeout: 15_000 });
    await page.waitForSelector('.connection-live', { timeout: 15_000 });
    const backupItem = page.locator('.backup-item').first();
    await backupItem.waitFor({ timeout: 15_000 });
    await backupItem
      .getByRole('button', { name: uiLabels.verifyBackup })
      .click();
    await page
      .locator('.backup-notice')
      .filter({ hasText: uiLabels.backupVerified })
      .waitFor({ timeout: 15_000 });
    await backupItem
      .getByRole('button', { name: uiLabels.restoreBackup })
      .click();
    await page
      .locator('.backup-notice')
      .filter({ hasText: uiLabels.restoreScheduled })
      .waitFor({ timeout: 15_000 });
    backupInteraction = {
      verified: true,
      restoreScheduled: true,
    };
  }
  await page.getByTestId('diagnostic-ping').click();
  await page
    .getByText('diagnostic.ping', { exact: true })
    .last()
    .waitFor({ timeout: 10_000 });
  if (discoverAgents) {
    await page.getByRole('button', { name: 'Run safe discovery' }).click();
    await page.locator('.agent-card').first().waitFor({ timeout: 15_000 });
    await page
      .getByRole('button', { name: 'Run safe discovery' })
      .waitFor({ timeout: 15_000 });
  }
  if (scanEnvironment) {
    await page
      .getByRole('button', { name: uiLabels.scanEnvironment })
      .click();
    await page.locator('.environment-card').first().waitFor({
      timeout: 30_000,
    });
    await page
      .getByRole('button', { name: uiLabels.scanEnvironment })
      .waitFor({ timeout: 30_000 });
  }

  let layout;
  if (requestedViewport) {
    const [width, height] = requestedViewport;
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.waitForTimeout(200);
    layout = await page.evaluate(() => {
      const undersizedTargets = Array.from(
        document.querySelectorAll('button, a[href], summary'),
      )
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label:
              element.getAttribute('aria-label')?.trim() ||
              element.textContent?.trim().replace(/\s+/gu, ' ').slice(0, 80) ||
              element.tagName,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        })
        .filter(
          (target) =>
            target.width > 0 &&
            target.height > 0 &&
            (target.width < 24 || target.height < 24),
        );

      return {
        innerWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        undersizedTargets,
        overflowingElements: Array.from(
          document.querySelectorAll('body *'),
        )
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              label:
                element.getAttribute('aria-label')?.trim() ||
                element.textContent
                  ?.trim()
                  .replace(/\s+/gu, ' ')
                  .slice(0, 80) ||
                element.tagName,
              className:
                typeof element.className === 'string'
                  ? element.className
                  : '',
              left: Math.round(rect.left),
              right: Math.round(rect.right),
              width: Math.round(rect.width),
            };
          })
          .filter(
            (element) =>
              element.width > 0 &&
              (element.right > window.innerWidth + 1 ||
                element.left < -1),
          )
          .slice(0, 20),
      };
    });
    if (layout.documentWidth > layout.innerWidth + 1) {
      throw new Error(
        `horizontal overflow at ${width}x${height}: ${layout.documentWidth}px document; ${JSON.stringify(layout.overflowingElements)}`,
      );
    }
    if (layout.undersizedTargets.length > 0) {
      throw new Error(
        `interactive targets below 24px at ${width}x${height}: ${JSON.stringify(layout.undersizedTargets)}`,
      );
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  await page.screenshot({ path: screenshotPath, fullPage: true });

  const summary = {
    title: await page.title(),
    url: page.url(),
    listeningAddresses: listeningAddresses(
      Number(new URL(page.url()).port),
    ),
    streamState: await page.locator('.connection').innerText(),
    eventCount: await page.locator('.event-list li').count(),
    agentCount: await page.locator('.agent-card').count(),
    environmentToolCount: await page.locator('.environment-card').count(),
    taskCount: await page.locator('.task-card').count(),
    documentLanguage: await page.evaluate(() => document.documentElement.lang),
    documentTheme: await page.evaluate(
      () => document.documentElement.dataset.theme,
    ),
    seededTaskGraph,
    taskInteraction,
    collaborationInteraction,
    decisionInteraction,
    decisionCount: await page.locator('.decision-card').count(),
    pluginInteraction,
    pluginCount: await page.locator('.ecosystem-card').count(),
    backupInteraction,
    backupCount: await page.locator('.backup-item').count(),
    emulatedViewport: requestedViewport
      ? { width: requestedViewport[0], height: requestedViewport[1], layout }
      : null,
    pageErrors,
    consoleErrors,
    screenshotPath,
    ...processLog,
  };

  await writeFile(
    path.join(
      artifactDirectory,
      packaged
        ? 's1-packaged-verification.json'
        : 's1-ui-verification.json',
    ),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  process.stdout.write(`${JSON.stringify(summary)}\n`);

  await page.close();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4_000);
    electronProcess.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
} finally {
  await browser?.close().catch(() => undefined);
  await stopElectron();
  if (!providedDataRoot) {
    await removeVerificationData(verificationDataRoot);
  }
}
