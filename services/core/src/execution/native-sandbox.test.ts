import { describe, expect, it } from 'vitest';

import {
  buildNativeSandboxArgs,
  buildNativeSandboxEnvironment,
  mergeNativeSandboxArgs,
  parseCodexJsonOutput,
  parseDshJsonOutput,
} from './native-sandbox.js';

describe('native Agent sandbox arguments', () => {
  it('builds a read-only Codex sandbox with network disabled', () => {
    expect(
      buildNativeSandboxArgs('codex-cli', {
        workspaceAccess: 'read',
        filesystemAccess: 'none',
        network: 'deny',
      }),
    ).toEqual([
      '--sandbox',
      'read-only',
      '-c',
      'windows.sandbox="unelevated"',
      '-c',
      'sandbox_workspace_write.network_access=false',
    ]);
  });

  it('builds a writable Codex sandbox with network enabled', () => {
    expect(
      buildNativeSandboxArgs('codex-cli', {
        workspaceAccess: 'write',
        filesystemAccess: 'read',
        network: 'allow',
      }),
    ).toEqual([
      '--sandbox',
      'workspace-write',
      '-c',
      'windows.sandbox="unelevated"',
      '-c',
      'sandbox_workspace_write.network_access=true',
    ]);
  });

  it('places Codex options after the exec subcommand', () => {
    expect(
      mergeNativeSandboxArgs(
        'codex-cli',
        ['exec', '--json', '--skip-git-repo-check', '-'],
        {
          workspaceAccess: 'write',
          filesystemAccess: 'none',
          network: 'allow',
        },
      ),
    ).toEqual([
      'exec',
      '--sandbox',
      'workspace-write',
      '-c',
      'windows.sandbox="unelevated"',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '--json',
      '--skip-git-repo-check',
      '-',
    ]);
  });

  it('extracts the final Codex message and actual usage from JSONL', () => {
    const output = [
      '{"type":"thread.started","thread_id":"thread.one"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"4"}}',
      '{"type":"turn.completed","usage":{"input_tokens":120,"cached_input_tokens":80,"output_tokens":9}}',
    ].join('\n');

    expect(parseCodexJsonOutput(output)).toEqual({
      summary: '4',
      inputTokens: 120,
      outputTokens: 9,
    });
  });

  it('maps DSH permissions to its native sandbox environment', () => {
    expect(
      buildNativeSandboxEnvironment('dsh-headless', {
        workspaceAccess: 'read',
        filesystemAccess: 'none',
        network: 'deny',
      }),
    ).toEqual({
      DSH_PERMISSION_MODE: 'read-only',
    });
    expect(
      buildNativeSandboxEnvironment('dsh-headless', {
        workspaceAccess: 'write',
        filesystemAccess: 'read',
        network: 'allow',
      }),
    ).toEqual({
      DSH_PERMISSION_MODE: 'workspace-write',
    });
  });

  it('extracts the final DSH message and step usage from JSONL', () => {
    const output = [
      '{"type":"session","sessionId":"session.one"}',
      '{"type":"status","phase":"step_end","usage":{"inputTokens":120,"outputTokens":9}}',
      '{"type":"final","text":"4"}',
    ].join('\n');

    expect(parseDshJsonOutput(output)).toEqual({
      summary: '4',
      inputTokens: 120,
      outputTokens: 9,
    });
  });
});
