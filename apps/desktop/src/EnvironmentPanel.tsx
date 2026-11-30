import type {
  EnvironmentCategory,
  EnvironmentSnapshot,
  EnvironmentToolRecord,
} from '@madh/contracts';
import {
  BadgeCheck,
  Binary,
  Box,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleX,
  Code2,
  Cpu,
  Database,
  Download,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  Hammer,
  HardDrive,
  Package,
  ScanSearch,
  SquareTerminal,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUiSettings } from './i18n';

interface EnvironmentPanelProps {
  snapshot: EnvironmentSnapshot | null;
  scanning: boolean;
  onScan: () => void;
}

const categoryIcons: Record<EnvironmentCategory, LucideIcon> = {
  runtime: Cpu,
  'build-tool': Hammer,
  compiler: Binary,
  ide: Code2,
  database: Database,
  container: Box,
  shell: SquareTerminal,
  'package-manager': Package,
  other: HardDrive,
};

const categoryLabels: Record<EnvironmentCategory, string> = {
  runtime: 'Runtime',
  'build-tool': 'Build tool',
  compiler: 'Compiler',
  ide: 'IDE',
  database: 'Database',
  container: 'Container',
  shell: 'Shell',
  'package-manager': 'Package manager',
  other: 'Tool',
};

function relativeTime(timestamp: string | null): string {
  if (!timestamp) {
    return 'Not scanned yet';
  }
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(timestamp).getTime()) / 1_000),
  );
  if (seconds < 60) {
    return 'Just now';
  }
  if (seconds < 3_600) {
    return `${Math.floor(seconds / 60)}m ago`;
  }
  return `${Math.floor(seconds / 3_600)}h ago`;
}

function statePresentation(state: EnvironmentToolRecord['state']) {
  if (state === 'ready') {
    return { label: 'Ready', icon: CircleCheck };
  }
  if (state === 'degraded') {
    return { label: 'Needs attention', icon: TriangleAlert };
  }
  return { label: 'Missing', icon: CircleX };
}

function StatusValue({
  label,
  value,
}: {
  label: string;
  value: boolean | null;
}) {
  const Icon =
    value === true ? CircleCheck : value === null ? CircleHelp : CircleX;
  return (
    <span
      className={`environment-check ${
        value === true
          ? 'environment-check-true'
          : value === null
            ? 'environment-check-unknown'
            : 'environment-check-false'
      }`}
    >
      <Icon aria-hidden="true" />
      {label}
    </span>
  );
}

function EnvironmentToolCard({ tool }: { tool: EnvironmentToolRecord }) {
  const { t } = useUiSettings();
  const CategoryIcon = categoryIcons[tool.category];
  const state = statePresentation(tool.state);
  const StateIcon = state.icon;
  const supportedCapabilities = tool.capabilities.filter(
    (capability) => capability.supported,
  );

  return (
    <article className="environment-card">
      <div className="environment-card-top">
        <div className="environment-identity">
          <span className="environment-icon">
            <CategoryIcon aria-hidden="true" />
          </span>
          <div>
            <span className="environment-category">
              {t(categoryLabels[tool.category])}
            </span>
            <strong>{tool.displayName}</strong>
          </div>
        </div>
        <span
          className={`environment-state environment-state-${tool.state}`}
        >
          <StateIcon aria-hidden="true" />
          {t(state.label)}
        </span>
      </div>

      <div className="environment-version">
        <span>
          <GitBranch aria-hidden="true" />
          {t('Version')}
        </span>
        <strong>{tool.version ?? t('Unknown')}</strong>
      </div>

      <div className="environment-checks">
        <StatusValue label={t('Installed')} value={tool.installed} />
        <StatusValue label={t('Executable')} value={tool.executable} />
        <StatusValue label={t('Compatible')} value={tool.versionCompatible} />
        <StatusValue label={t('Runnable')} value={tool.runnable} />
      </div>

      <div className="environment-path">
        <FolderOpen aria-hidden="true" />
        <span title={tool.selectedPath ?? t('No executable selected')}>
          {tool.selectedPath ?? t('No executable selected')}
        </span>
      </div>

      {tool.pathConflict ? (
        <p className="environment-conflict">
          <GitCompareArrows aria-hidden="true" />
          {tool.pathCandidates.length} candidates found on PATH
        </p>
      ) : null}

      {supportedCapabilities.length > 0 ? (
        <div className="environment-capabilities">
          {supportedCapabilities.slice(0, 3).map((capability) => (
            <span key={capability.id}>
              <BadgeCheck aria-hidden="true" />
              {capability.name}
            </span>
          ))}
        </div>
      ) : null}

      {tool.diagnostics.length > 0 ? (
        <details className="environment-diagnostics">
          <summary>
            <CircleAlert aria-hidden="true" />
            {tool.diagnostics.length} diagnostic
            {tool.diagnostics.length === 1 ? '' : 's'}
          </summary>
          <ul>
            {tool.diagnostics.map((diagnostic) => (
              <li key={diagnostic}>{diagnostic}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}

export function EnvironmentPanel({
  snapshot,
  scanning,
  onScan,
}: EnvironmentPanelProps) {
  const { t } = useUiSettings();
  const [selectedCategory, setSelectedCategory] = useState<
    EnvironmentCategory | 'all'
  >('all');
  const tools = snapshot?.tools ?? [];
  const installed = tools.filter((tool) => tool.installed);
  const missing = tools.filter((tool) => !tool.installed);
  const ready = tools.filter((tool) => tool.state === 'ready').length;
  const degraded = tools.filter((tool) => tool.state === 'degraded').length;
  const conflicts = tools.filter((tool) => tool.pathConflict).length;
  const installedCategories = [
    ...new Set(installed.map((tool) => tool.category)),
  ];

  useEffect(() => {
    if (
      selectedCategory !== 'all' &&
      !installedCategories.includes(selectedCategory)
    ) {
      setSelectedCategory('all');
    }
  }, [installedCategories, selectedCategory]);
  const visibleTools =
    selectedCategory === 'all'
      ? installed
      : installed.filter((tool) => tool.category === selectedCategory);

  return (
    <section className="panel environment-panel" id="environment">
      <div className="panel-heading environment-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <Cpu aria-hidden="true" />
            {t('DEVELOPMENT ENVIRONMENT')}
          </p>
          <h2>{t('Local capability registry')}</h2>
          <p className="panel-intro">
            {t('Read-only evidence for runtimes, compilers, tools, databases, and containers.')}
          </p>
        </div>
        <div className="environment-actions">
          <span className="environment-last-scan">
            {t('Last scan:')} {relativeTime(snapshot?.lastDetectedAt ?? null)}
          </span>
          <a
            aria-label="Export environment report"
            className="icon-action"
            download="madh-environment-report.json"
            href="/api/v1/environment/report"
            title="Export environment report"
          >
            <Download aria-hidden="true" />
          </a>
          <button
            className="secondary-action"
            disabled={scanning}
            type="button"
            onClick={onScan}
          >
            <span className="button-icon">
              <ScanSearch aria-hidden="true" />
            </span>
            {scanning ? t('Scanning…') : t('Run environment scan')}
          </button>
        </div>
      </div>

      <div className="environment-summary" aria-label="Environment summary">
        <span>
          <CircleCheck aria-hidden="true" />
          <strong>{ready}</strong>
          {t('Ready')}
        </span>
        <span>
          <TriangleAlert aria-hidden="true" />
          <strong>{degraded}</strong>
          {t('Needs attention')}
        </span>
        <span>
          <GitCompareArrows aria-hidden="true" />
          <strong>{conflicts}</strong>
          {t('PATH conflicts')}
        </span>
        <span>
          <CircleX aria-hidden="true" />
          <strong>{missing.length}</strong>
          {t('Not detected')}
        </span>
      </div>

      {installedCategories.length > 1 ? (
        <div
          className="environment-filters"
          aria-label="Filter environment tools"
        >
          <button
            aria-pressed={selectedCategory === 'all'}
            className="environment-filter"
            type="button"
            onClick={() => setSelectedCategory('all')}
          >
            <Cpu aria-hidden="true" />
            All
            <span>{installed.length}</span>
          </button>
          {installedCategories.map((category) => {
            const Icon = categoryIcons[category];
            const count = installed.filter(
              (tool) => tool.category === category,
            ).length;
            return (
              <button
                aria-pressed={selectedCategory === category}
                className="environment-filter"
                key={category}
                type="button"
                onClick={() => setSelectedCategory(category)}
              >
                <Icon aria-hidden="true" />
                {t(categoryLabels[category])}
                <span>{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {installed.length > 0 ? (
        <div className="environment-grid">
          {visibleTools.map((tool) => (
            <EnvironmentToolCard key={tool.id} tool={tool} />
          ))}
        </div>
      ) : (
        <div className="environment-empty">
          <span aria-hidden="true">
            <Cpu />
          </span>
          <div>
            <strong>No environment snapshot yet</strong>
            <p>
              Run a read-only scan to register local toolchains and their
              verified capabilities.
            </p>
          </div>
        </div>
      )}

      {missing.length > 0 ? (
        <details className="environment-missing">
          <summary>
            <CircleX aria-hidden="true" />
            {t('Not detected')}
            <span>{missing.length}</span>
          </summary>
          <div>
            {missing.map((tool) => {
              const Icon = categoryIcons[tool.category];
              return (
                <span className="environment-missing-chip" key={tool.id}>
                  <Icon aria-hidden="true" />
                  {tool.displayName}
                </span>
              );
            })}
          </div>
        </details>
      ) : null}
    </section>
  );
}
