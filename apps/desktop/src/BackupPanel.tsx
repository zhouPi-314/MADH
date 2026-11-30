import type { BackupManifest } from '@madh/contracts';
import {
  ArchiveRestore,
  CheckCircle2,
  DatabaseBackup,
  HardDrive,
} from 'lucide-react';

import { useUiSettings } from './i18n';

interface BackupPanelProps {
  backups: BackupManifest[];
  busy: boolean;
  notice: string | null;
  onCreate: () => void;
  onVerify: (backupId: string) => void;
  onRestore: (backupId: string) => void;
}

export function BackupPanel({
  backups,
  busy,
  notice,
  onCreate,
  onVerify,
  onRestore,
}: BackupPanelProps) {
  const { t } = useUiSettings();

  return (
    <section className="panel backup-panel" id="backups">
      <div className="panel-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <DatabaseBackup aria-hidden="true" />
            {t('BACKUP & RESTORE')}
          </p>
          <h2>{t('Verified local recovery points')}</h2>
          <p className="panel-intro">
            {t('SQLite integrity, database digest, and plugin data are checked before a restore is scheduled.')}
          </p>
        </div>
        <button
          className="primary-action"
          disabled={busy}
          type="button"
          onClick={onCreate}
        >
          <DatabaseBackup aria-hidden="true" />
          {t('Create backup')}
        </button>
      </div>

      <div className="backup-list">
        {backups.length === 0 ? (
          <p className="backup-empty">{t('No backups created yet.')}</p>
        ) : (
          backups.map((backup) => (
            <article className="backup-item" key={backup.id}>
              <div>
                <strong>
                  <CheckCircle2 aria-hidden="true" />
                  {backup.integrity}
                </strong>
                <span>{new Date(backup.createdAt).toLocaleString()}</span>
              </div>
              <dl>
                <div>
                  <dt>{t('Database')}</dt>
                  <dd>
                    <HardDrive aria-hidden="true" />
                    {(backup.databaseBytes / 1024).toFixed(1)} KiB
                  </dd>
                </div>
                <div>
                  <dt>{t('Plugin data')}</dt>
                  <dd>{backup.pluginDataIncluded ? t('Included') : t('Not included')}</dd>
                </div>
                <div>
                  <dt>{t('Digest')}</dt>
                  <dd title={backup.databaseDigest}>
                    {backup.databaseDigest.slice(0, 12)}…
                  </dd>
                </div>
              </dl>
              <div className="backup-actions">
                <button
                  className="secondary-action"
                  disabled={busy}
                  type="button"
                  onClick={() => onVerify(backup.id)}
                >
                  <CheckCircle2 aria-hidden="true" />
                  {t('Verify')}
                </button>
                <button
                  className="secondary-action"
                  disabled={busy}
                  type="button"
                  onClick={() => onRestore(backup.id)}
                >
                  <ArchiveRestore aria-hidden="true" />
                  {t('Restore on next launch')}
                </button>
              </div>
            </article>
          ))
        )}
      </div>
      {notice ? (
        <p className="backup-notice" aria-live="polite">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
