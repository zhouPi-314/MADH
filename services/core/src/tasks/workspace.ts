import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export type WorkspaceBoundaryErrorCode =
  | 'workspace_absolute_required'
  | 'workspace_not_found'
  | 'workspace_not_directory'
  | 'workspace_unavailable'
  | 'workspace_escape';

export class WorkspaceBoundaryError extends Error {
  constructor(
    public readonly code: WorkspaceBoundaryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WorkspaceBoundaryError';
  }
}

function insideWorkspace(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  );
}

export async function inspectWorkspaceRoot(value: string): Promise<string> {
  if (!path.isAbsolute(value)) {
    throw new WorkspaceBoundaryError(
      'workspace_absolute_required',
      'Project workspace root must be an absolute path',
    );
  }

  const resolved = path.resolve(value);
  try {
    const metadata = await stat(resolved);
    if (!metadata.isDirectory()) {
      throw new WorkspaceBoundaryError(
        'workspace_not_directory',
        'Project workspace root must be a directory',
      );
    }
    return await realpath(resolved);
  } catch (error) {
    if (error instanceof WorkspaceBoundaryError) {
      throw error;
    }
    throw new WorkspaceBoundaryError(
      'workspace_not_found',
      `Project workspace root is not accessible: ${resolved}`,
    );
  }
}

export function resolveExecutionCwd(
  workspaceRoot: string | null,
  configuredCwd?: string,
): string {
  if (!workspaceRoot) {
    throw new WorkspaceBoundaryError(
      'workspace_unavailable',
      'Project has no workspace root',
    );
  }

  const root = path.resolve(workspaceRoot);
  const candidate = configuredCwd
    ? path.resolve(root, configuredCwd)
    : root;
  if (!insideWorkspace(root, candidate)) {
    throw new WorkspaceBoundaryError(
      'workspace_escape',
      `Execution directory escapes the project workspace: ${candidate}`,
    );
  }
  return candidate;
}

export async function inspectExecutionCwd(
  workspaceRoot: string,
  configuredCwd?: string,
): Promise<string> {
  const candidate = resolveExecutionCwd(workspaceRoot, configuredCwd);
  try {
    const realRoot = await realpath(workspaceRoot);
    const realCandidate = await realpath(candidate);
    if (!insideWorkspace(realRoot, realCandidate)) {
      throw new WorkspaceBoundaryError(
        'workspace_escape',
        `Execution directory resolves outside the project workspace: ${realCandidate}`,
      );
    }
    return realCandidate;
  } catch (error) {
    if (error instanceof WorkspaceBoundaryError) {
      throw error;
    }
    throw new WorkspaceBoundaryError(
      'workspace_not_found',
      `Execution directory is not accessible: ${candidate}`,
    );
  }
}
