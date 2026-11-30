import type { AgentExecutionSandbox } from './runtime.js';

export type NativeSandboxStrategy = 'codex-cli' | 'dsh-headless';

export function buildNativeSandboxArgs(
  strategy: NativeSandboxStrategy,
  sandbox: AgentExecutionSandbox,
): string[] {
  if (strategy === 'dsh-headless') {
    return [];
  }
  if (strategy !== 'codex-cli') {
    throw new Error(`Unsupported native sandbox strategy: ${strategy}`);
  }
  return [
    '--sandbox',
    sandbox.workspaceAccess === 'write' ? 'workspace-write' : 'read-only',
    '-c',
    'windows.sandbox="unelevated"',
    '-c',
    `sandbox_workspace_write.network_access=${
      sandbox.network === 'allow' ? 'true' : 'false'
    }`,
  ];
}

export function mergeNativeSandboxArgs(
  strategy: NativeSandboxStrategy,
  args: ReadonlyArray<string>,
  sandbox: AgentExecutionSandbox,
): string[] {
  if (strategy === 'dsh-headless') {
    return [...args];
  }
  if (strategy !== 'codex-cli') {
    throw new Error(
      `Invalid native sandbox command shape for strategy: ${strategy}`,
    );
  }
  if (args[0] === 'exec') {
    return [
      args[0],
      ...buildNativeSandboxArgs(strategy, sandbox),
      ...args.slice(1),
    ];
  }
  return [...args, ...buildNativeSandboxArgs(strategy, sandbox)];
}

export function buildNativeSandboxEnvironment(
  strategy: NativeSandboxStrategy,
  sandbox: AgentExecutionSandbox,
): Record<string, string> {
  if (strategy === 'dsh-headless') {
    return {
      DSH_PERMISSION_MODE:
        sandbox.workspaceAccess === 'write'
          ? 'workspace-write'
          : 'read-only',
    };
  }
  return {};
}

export function parseCodexJsonOutput(output: string): {
  summary: string;
  inputTokens: number;
  outputTokens: number;
} | null {
  let summary: string | null = null;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const item = event.item;
    if (
      event.type === 'item.completed' &&
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>).type === 'agent_message' &&
      typeof (item as Record<string, unknown>).text === 'string'
    ) {
      summary = String((item as Record<string, unknown>).text);
    }
    if (event.type === 'turn.completed') {
      const usage = event.usage;
      if (typeof usage === 'object' && usage !== null) {
        const values = usage as Record<string, unknown>;
        if (typeof values.input_tokens === 'number') {
          inputTokens = values.input_tokens;
        }
        if (typeof values.output_tokens === 'number') {
          outputTokens = values.output_tokens;
        }
      }
    }
  }
  if (summary === null || inputTokens === null || outputTokens === null) {
    return null;
  }
  return { summary, inputTokens, outputTokens };
}

export function parseDshJsonOutput(output: string): {
  summary: string;
  inputTokens: number;
  outputTokens: number;
} | null {
  let summary: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event.type === 'final' && typeof event.text === 'string') {
      summary = event.text;
    }
    if (
      event.type === 'status' &&
      event.phase === 'step_end' &&
      typeof event.usage === 'object' &&
      event.usage !== null
    ) {
      const usage = event.usage as Record<string, unknown>;
      if (
        typeof usage.inputTokens === 'number' &&
        typeof usage.outputTokens === 'number'
      ) {
        inputTokens += usage.inputTokens;
        outputTokens += usage.outputTokens;
        sawUsage = true;
      }
    }
  }
  return summary === null || !sawUsage
    ? null
    : { summary, inputTokens, outputTokens };
}
