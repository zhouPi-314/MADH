import type {
  AgentRecord,
  EnvironmentSnapshot,
  PluginCatalogItem,
  PluginInvokeRequest,
  PluginManifest,
  PluginPermission,
} from '@madh/contracts';
import {
  BadgeCheck,
  Blocks,
  Download,
  PackageCheck,
  Play,
  Power,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState } from 'react';

import { useUiSettings } from './i18n';

interface EcosystemPanelProps {
  catalog: PluginCatalogItem[];
  agents: AgentRecord[];
  environment: EnvironmentSnapshot | null;
  busy: boolean;
  output: string | null;
  onInstall: (pluginId: string) => void;
  onPermissions: (
    pluginId: string,
    permissions: PluginPermission[],
  ) => void;
  onEnable: (pluginId: string) => void;
  onDisable: (pluginId: string) => void;
  onUpdate: (pluginId: string) => void;
  onUninstall: (pluginId: string) => void;
  onInvoke: (pluginId: string, request: PluginInvokeRequest) => void;
  onImport: (manifest: PluginManifest) => void;
}

export function EcosystemPanel({
  catalog,
  agents,
  environment,
  busy,
  output,
  onInstall,
  onPermissions,
  onEnable,
  onDisable,
  onUpdate,
  onUninstall,
  onInvoke,
  onImport,
}: EcosystemPanelProps) {
  const { t } = useUiSettings();
  const [query, setQuery] = useState('');
  const [reportTitle, setReportTitle] = useState('MADH report');
  const [reportContent, setReportContent] = useState(
    'Verified local ecosystem output.',
  );
  const [importError, setImportError] = useState<string | null>(null);
  const filtered = catalog.filter((item) => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) {
      return true;
    }
    return `${item.manifest.name} ${item.manifest.description} ${item.manifest.publisher}`
      .toLocaleLowerCase()
      .includes(normalized);
  });
  const installed = catalog
    .map((item) => item.installed)
    .filter((item) => item !== null);
  const environmentReady =
    environment?.tools.filter((tool) => tool.state === 'ready').length ?? 0;

  return (
    <section className="panel ecosystem-panel" id="ecosystem">
      <div className="panel-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <Blocks aria-hidden="true" />
            {t('ECOSYSTEM HUB')}
          </p>
          <h2>{t('Installed capability, explicit permission')}</h2>
          <p className="panel-intro">
            {t('Agent, tool, and declarative plugin inventory with source, license, permission, and integrity evidence.')}
          </p>
        </div>
        <div className="ecosystem-heading-actions">
          <label className="ecosystem-search">
            <Search aria-hidden="true" />
            <input
              aria-label={t('Search ecosystem')}
              placeholder={t('Search ecosystem')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <label className="secondary-action ecosystem-import">
            <Upload aria-hidden="true" />
            {t('Import local manifest')}
            <input
              accept="application/json,.json"
              type="file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) {
                  return;
                }
                void file.text().then((text) => {
                  try {
                    const manifest = JSON.parse(text) as PluginManifest;
                    setImportError(null);
                    onImport(manifest);
                  } catch {
                    setImportError(t('Plugin manifest JSON is invalid.'));
                  }
                });
              }}
            />
          </label>
        </div>
      </div>

      {importError ? <p className="decision-warning">{importError}</p> : null}

      <div className="ecosystem-summary">
        <article>
          <strong>{agents.length}</strong>
          <span>{t('Agents')}</span>
        </article>
        <article>
          <strong>{environmentReady}</strong>
          <span>{t('Ready tools')}</span>
        </article>
        <article>
          <strong>{installed.length}</strong>
          <span>{t('Installed plugins')}</span>
        </article>
        <article>
          <strong>
            {installed.filter((plugin) => plugin.status === 'enabled').length}
          </strong>
          <span>{t('Enabled plugins')}</span>
        </article>
      </div>

      <div className="ecosystem-grid">
        {filtered.map((item) => {
          const plugin = item.installed;
          const status = plugin?.status ?? 'available';
          const canInvoke = status === 'enabled';
          return (
            <article className="ecosystem-card" key={item.manifest.id}>
              <div className="ecosystem-card-heading">
                <div>
                  <span className="ecosystem-kind">{t('PLUGIN')}</span>
                  <h3>{item.manifest.name}</h3>
                  <p>
                    {item.manifest.publisher} · v{item.manifest.version}
                  </p>
                </div>
                <span className={`plugin-status plugin-status-${status}`}>
                  {status}
                </span>
              </div>
              <p className="ecosystem-description">
                {item.manifest.description}
              </p>
              <dl className="ecosystem-facts">
                <div>
                  <dt>{t('License')}</dt>
                  <dd>{item.manifest.license}</dd>
                </div>
                <div>
                  <dt>{t('Source')}</dt>
                  <dd>{item.manifest.source}</dd>
                </div>
                <div>
                  <dt>{t('Permissions')}</dt>
                  <dd>{item.manifest.permissions.join(', ') || 'none'}</dd>
                </div>
                <div>
                  <dt>{t('Package digest')}</dt>
                  <dd title={item.packageDigest}>
                    {item.packageDigest.slice(0, 12)}…
                  </dd>
                </div>
              </dl>
              {plugin ? (
                <div className="ecosystem-granted">
                  <ShieldCheck aria-hidden="true" />
                  <span>
                    {t('Granted')}:{' '}
                    {plugin.grantedPermissions.join(', ') || 'none'}
                  </span>
                </div>
              ) : null}
              <div className="ecosystem-actions">
                {!plugin ? (
                  <button
                    className="secondary-action"
                    disabled={busy || !item.available}
                    type="button"
                    onClick={() => onInstall(item.manifest.id)}
                  >
                    <Download aria-hidden="true" />
                    {t('Install')}
                  </button>
                ) : null}
                {plugin?.status === 'installed' ? (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      onPermissions(
                        item.manifest.id,
                        item.manifest.permissions,
                      )
                    }
                  >
                    <ShieldCheck aria-hidden="true" />
                    {t('Grant required permissions')}
                  </button>
                ) : null}
                {plugin?.status === 'configured' ||
                plugin?.status === 'disabled' ? (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    type="button"
                    onClick={() => onEnable(item.manifest.id)}
                  >
                    <Power aria-hidden="true" />
                    {t('Enable')}
                  </button>
                ) : null}
                {plugin?.status === 'enabled' ? (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    type="button"
                    onClick={() => onDisable(item.manifest.id)}
                  >
                    <Power aria-hidden="true" />
                    {t('Disable')}
                  </button>
                ) : null}
                {plugin?.status === 'update_available' ? (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    type="button"
                    onClick={() => onUpdate(item.manifest.id)}
                  >
                    <Upload aria-hidden="true" />
                    {t('Update')}
                  </button>
                ) : null}
                {plugin ? (
                  <button
                    className="secondary-action"
                    disabled={busy}
                    type="button"
                    onClick={() => onUninstall(item.manifest.id)}
                  >
                    <Trash2 aria-hidden="true" />
                    {t('Uninstall')}
                  </button>
                ) : null}
              </div>
              {canInvoke ? (
                <div className="plugin-invoke">
                  <label>
                    {t('Report title')}
                    <input
                      value={reportTitle}
                      onChange={(event) =>
                        setReportTitle(event.target.value)
                      }
                    />
                  </label>
                  <label>
                    {t('Report content')}
                    <textarea
                      rows={2}
                      value={reportContent}
                      onChange={(event) =>
                        setReportContent(event.target.value)
                      }
                    />
                  </label>
                  <button
                    className="primary-action"
                    disabled={
                      busy ||
                      reportTitle.trim().length === 0 ||
                      reportContent.trim().length === 0
                    }
                    type="button"
                    onClick={() =>
                      onInvoke(item.manifest.id, {
                        operation: 'render_markdown',
                        title: reportTitle.trim(),
                        summary: '',
                        sections: [
                          {
                            heading: 'Report',
                            content: reportContent.trim(),
                          },
                        ],
                        estimatedInputTokens: 2_000,
                        estimatedOutputTokens: 2_000,
                        requestedDurationMs: 5_000,
                      })
                    }
                  >
                    <Play aria-hidden="true" />
                    {t('Run budgeted plugin')}
                  </button>
                </div>
              ) : null}
              {plugin ? (
                <p className="ecosystem-install-path" title={plugin.installPath}>
                  {plugin.installPath}
                </p>
              ) : null}
            </article>
          );
        })}
      </div>
      {filtered.length === 0 ? (
        <p className="ecosystem-empty">
          <PackageCheck aria-hidden="true" />
          {t('No ecosystem items match this search.')}
        </p>
      ) : null}
      {output ? (
        <pre className="plugin-output" aria-live="polite">
          {output}
        </pre>
      ) : null}
      <p className="ecosystem-boundary">
        <BadgeCheck aria-hidden="true" />
        {t('S8 runs declarative handlers only; arbitrary third-party code remains disabled until an OS sandbox is verified.')}
      </p>
    </section>
  );
}
