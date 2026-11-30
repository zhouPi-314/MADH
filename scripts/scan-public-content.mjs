import { execFileSync } from 'node:child_process';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const artifactDirectory = path.join(repositoryRoot, 'artifacts');
const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  {
    cwd: repositoryRoot,
    encoding: 'buffer',
  },
)
  .toString('utf8')
  .split('\0')
  .filter(Boolean);

const username = os.userInfo().username;
const findings = [];
const rules = [
  {
    id: 'private-key',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  },
  {
    id: 'openai-token',
    pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/u,
  },
  {
    id: 'github-token',
    pattern: /\bghp_[A-Za-z0-9]{20,}\b/u,
  },
  {
    id: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
  },
  {
    id: 'current-user-path',
    pattern: new RegExp(
      `C:\\\\Users\\\\${username.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`,
      'iu',
    ),
  },
];

for (const relativePath of files) {
  const absolutePath = path.join(repositoryRoot, relativePath);
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile() || fileStat.size > 2 * 1024 * 1024) {
    continue;
  }
  const bytes = await readFile(absolutePath);
  if (bytes.includes(0)) {
    continue;
  }
  const text = bytes.toString('utf8');
  for (const rule of rules) {
    if (rule.pattern.test(text)) {
      findings.push({ rule: rule.id, path: relativePath });
    }
  }
}

await mkdir(artifactDirectory, { recursive: true });
const result = {
  status: findings.length === 0 ? 'pass' : 'fail',
  scannedTrackedFiles: files.length,
  rules: rules.map((rule) => rule.id),
  findings,
  generatedAt: new Date().toISOString(),
};
await writeFile(
  path.join(artifactDirectory, 's9-public-content-scan.json'),
  `${JSON.stringify(result, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(result)}\n`);
if (findings.length > 0) {
  process.exitCode = 1;
}
