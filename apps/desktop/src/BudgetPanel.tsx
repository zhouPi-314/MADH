import type { BudgetPolicy, BudgetSummary } from '@madh/contracts';
import { Activity, Cpu, Gauge, HardDrive, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

import { useUiSettings } from './i18n';

export interface ResourceSnapshot {
  capturedAt: string;
  cpu: { logicalCores: number; loadPercent: number | null };
  memory: {
    totalBytes: number;
    freeBytes: number;
    reserveBytes: number;
    availableForTasksBytes: number;
  };
  process: { rssBytes: number };
  gpu: {
    available: boolean;
    name: string | null;
    totalVramBytes: number | null;
    freeVramBytes: number | null;
    reason: string | null;
  };
  recommendedConcurrency: number;
}

interface BudgetPanelProps {
  summary: BudgetSummary | null;
  resources: ResourceSnapshot | null;
  historyCount: number;
  busy: boolean;
  onUpdatePolicy: (policy: BudgetPolicy) => void;
}

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function BudgetPanel({
  summary,
  resources,
  historyCount,
  busy,
  onUpdatePolicy,
}: BudgetPanelProps) {
  const { t } = useUiSettings();
  const [totalTokens, setTotalTokens] = useState(
    summary?.policy.totalTokens ?? 200_000,
  );
  const [perCallTokens, setPerCallTokens] = useState(
    summary?.policy.perCallTokens ?? 50_000,
  );
  const [maxCalls, setMaxCalls] = useState(summary?.policy.maxCalls ?? 100);
  const [maxConcurrency, setMaxConcurrency] = useState(
    summary?.policy.maxConcurrency ?? 4,
  );

  if (!summary || !resources) {
    return (
      <section className="panel budget-panel" id="budget">
        <div className="task-loading">{t('Loading budget and resources…')}</div>
      </section>
    );
  }

  return (
    <section className="panel budget-panel" id="budget">
      <div className="panel-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <Gauge aria-hidden="true" />
            {t('DETERMINISTIC BUDGET')}
          </p>
          <h2>{t('Local hard limits and resource headroom')}</h2>
          <p className="panel-intro">
            {t('Actual, estimated, and unavailable usage remain separate.')}
          </p>
        </div>
        <span className="budget-mode">
          <ShieldCheck aria-hidden="true" />
          {summary.policy.mode}
        </span>
      </div>

      <div className="budget-metrics">
        <article>
          <span>{t('Actual tokens')}</span>
          <strong>{summary.usedActualTokens}</strong>
          <small>{t('Trusted usage only')}</small>
        </article>
        <article>
          <span>{t('Estimated tokens')}</span>
          <strong>{summary.usedEstimatedTokens}</strong>
          <small>{t('Never counted as actual')}</small>
        </article>
        <article>
          <span>{t('Reserved tokens')}</span>
          <strong>{summary.reservedTokens}</strong>
          <small>{t('Awaiting authorization')}</small>
        </article>
        <article>
          <span>{t('Calls / unknown usage')}</span>
          <strong>{summary.calls} / {summary.unknownUsageRecords}</strong>
          <small>{summary.activeCalls} {t('active')}</small>
        </article>
      </div>

      <div className="resource-strip">
        <span>
          <Cpu aria-hidden="true" />
          {resources.cpu.logicalCores} {t('CPU cores')}
          <strong>
            {resources.cpu.loadPercent === null
              ? t('Load unknown')
              : `${resources.cpu.loadPercent.toFixed(0)}%`}
          </strong>
        </span>
        <span>
          <HardDrive aria-hidden="true" />
          {t('Task memory')}
          <strong>{gb(resources.memory.availableForTasksBytes)}</strong>
        </span>
        <span>
          <Activity aria-hidden="true" />
          {t('Recommended concurrency')}
          <strong>{resources.recommendedConcurrency}</strong>
        </span>
        <span className="resource-unknown">
          <Gauge aria-hidden="true" />
          GPU
          <strong>{resources.gpu.available ? t('Available') : t('Unknown')}</strong>
        </span>
        <span>
          {t('Resource samples')}
          <strong>{historyCount}</strong>
        </span>
      </div>

      <form
        className="budget-policy-form"
        onSubmit={(event) => {
          event.preventDefault();
          onUpdatePolicy({
            ...summary.policy,
            totalTokens,
            perCallTokens,
            maxCalls,
            maxConcurrency,
          });
        }}
      >
        <label>
          {t('Total token limit')}
          <input
            min={1}
            type="number"
            value={totalTokens}
            onChange={(event) => setTotalTokens(Number(event.target.value))}
          />
        </label>
        <label>
          {t('Per-call limit')}
          <input
            min={1}
            type="number"
            value={perCallTokens}
            onChange={(event) => setPerCallTokens(Number(event.target.value))}
          />
        </label>
        <label>
          {t('Max calls')}
          <input
            min={1}
            type="number"
            value={maxCalls}
            onChange={(event) => setMaxCalls(Number(event.target.value))}
          />
        </label>
        <label>
          {t('Max concurrency')}
          <input
            min={1}
            max={resources.recommendedConcurrency}
            type="number"
            value={maxConcurrency}
            onChange={(event) =>
              setMaxConcurrency(Number(event.target.value))
            }
          />
        </label>
        <button className="primary-action" disabled={busy} type="submit">
          {t('Apply hard limits')}
        </button>
      </form>
    </section>
  );
}
