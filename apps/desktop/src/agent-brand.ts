import type { AgentRecord } from '@madh/contracts';

import codexIcon from './assets/agents/codex.png?url';
import deepSeekIcon from './assets/agents/deepseek-harness.png?url';
import doubaoIcon from './assets/agents/doubao.png?url';
import workBuddyIcon from './assets/agents/workbuddy.png?url';

export type AgentBrandTone =
  | 'codex'
  | 'deepseek'
  | 'doubao'
  | 'workbuddy';

export interface AgentBrandIcon {
  src: string;
  tone: AgentBrandTone;
}

type AgentIdentity = Pick<
  AgentRecord,
  'displayName' | 'id' | 'provider'
>;

const brandIcons: ReadonlyArray<AgentBrandIcon & {
  ids: ReadonlyArray<string>;
  tokens: ReadonlyArray<string>;
}> = [
  {
    ids: ['agent.codex-cli'],
    tokens: ['codex', 'openai'],
    src: codexIcon,
    tone: 'codex',
  },
  {
    ids: ['agent.deepseek-harness'],
    tokens: ['deepseek'],
    src: deepSeekIcon,
    tone: 'deepseek',
  },
  {
    ids: ['agent.doubao-desktop'],
    tokens: ['doubao', '豆包'],
    src: doubaoIcon,
    tone: 'doubao',
  },
  {
    ids: ['agent.workbuddy-desktop'],
    tokens: ['workbuddy', 'work buddy'],
    src: workBuddyIcon,
    tone: 'workbuddy',
  },
];

export function resolveAgentBrandIcon(
  agent: AgentIdentity,
): AgentBrandIcon | null {
  const exactMatch = brandIcons.find((brand) => brand.ids.includes(agent.id));
  if (exactMatch) {
    return { src: exactMatch.src, tone: exactMatch.tone };
  }

  const identity = `${agent.displayName} ${agent.provider}`.toLowerCase();
  const tokenMatch = brandIcons.find((brand) =>
    brand.tokens.some((token) => identity.includes(token)),
  );
  return tokenMatch
    ? { src: tokenMatch.src, tone: tokenMatch.tone }
    : null;
}
