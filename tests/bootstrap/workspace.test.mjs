import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('root workspace pins the supported Node and pnpm toolchain', async () => {
  const raw = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  const pkg = JSON.parse(raw);

  assert.equal(pkg.packageManager, 'pnpm@11.28.5');
  assert.equal(pkg.engines.node, '>=24.0.0');
  assert.deepEqual(pkg.workspaces, ['apps/*', 'packages/*', 'services/*']);
});
