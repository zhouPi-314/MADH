import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  WorkspaceBoundaryError,
  inspectWorkspaceRoot,
  resolveExecutionCwd,
} from './workspace.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('workspace boundaries', () => {
  it('keeps execution inside the project workspace and rejects sibling-prefix escape', () => {
    const root = 'C:\\projects\\alpha';

    expect(resolveExecutionCwd(root, 'packages\\core')).toBe(
      'C:\\projects\\alpha\\packages\\core',
    );
    expect(() =>
      resolveExecutionCwd(root, '..\\alpha-evil'),
    ).toThrow(WorkspaceBoundaryError);
  });

  it('canonicalizes an existing workspace directory', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'madh-workspace-'));
    temporaryDirectories.push(directory);
    const workspace = path.join(directory, 'project');
    await mkdir(workspace);

    await expect(inspectWorkspaceRoot(workspace)).resolves.toBe(
      await import('node:fs/promises').then(({ realpath }) =>
        realpath(workspace),
      ),
    );
  });

  it('rejects relative and missing workspace roots', async () => {
    await expect(inspectWorkspaceRoot('relative\\project')).rejects.toMatchObject({
      code: 'workspace_absolute_required',
    });
    await expect(
      inspectWorkspaceRoot(path.join(tmpdir(), `missing-${Date.now()}`)),
    ).rejects.toMatchObject({
      code: 'workspace_not_found',
    });
  });
});
