import { useState } from 'react';
import { CircleAlertIcon, ClockIcon, XIcon } from 'lucide-react';
import type { GeneratingAsset } from '../shared/model-library';
import { Button } from './components/ui/button';
import { Spinner } from './components/ui/spinner';
import type { Message } from './i18n/locale';
import { AssetMetadata } from './asset-metadata';
import { assetSourceLabel } from './asset-library';
import { formatBytes } from './lib/format-bytes';
import { useLanguage } from './language';

const labels = {
  submitting: 'assets.submitting', unconfirmed: 'assets.submissionUnconfirmed', queued: 'assets.queued', generating: 'assets.generating',
  awaitingDownload: 'assets.awaitingDownload', importing: 'assets.importingModel', retrying: 'assets.awaitingRetry',
  failed: 'assets.generationFailed', importFailed: 'assets.libraryImportFailed', expired: 'assets.downloadExpired'
} as const satisfies Record<GeneratingAsset['phase'], Message>;

export function canHideGeneration(phase: GeneratingAsset['phase']) {
  return phase === 'failed' || phase === 'importFailed' || phase === 'expired' || phase === 'unconfirmed';
}

export function GeneratingAssetCard({ task, onHide }: { task: GeneratingAsset; onHide: () => void }) {
  const { t, language } = useLanguage();
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const { phase, progress, retryTaskId } = task;
  const inactive = canHideGeneration(phase);
  const percent = progress !== undefined && progress >= 0 && progress <= 100
    ? (progress / 100).toLocaleString(language, { style: 'percent' }) : undefined;

  async function retry() {
    if (!retryTaskId || retrying) return;
    setRetrying(true);
    setRetryFailed(false);
    try { await window.studio.retryAssetDownload(retryTaskId); }
    catch { setRetryFailed(true); }
    finally { setRetrying(false); }
  }

  return <li className="min-w-0 rounded-2xl border bg-card p-2.5">
    <div className="relative grid aspect-video place-items-center rounded-lg bg-muted text-muted-foreground">
      {phase === 'unconfirmed' ? <ClockIcon aria-hidden="true" /> : inactive ? <CircleAlertIcon aria-hidden="true" />
        : <Spinner aria-hidden="true" className="size-6 motion-reduce:animate-none" />}
      <span className="absolute top-2 left-2 rounded-md bg-background/90 px-2 py-1 text-xs font-semibold text-foreground">{t('assets.meshFormat')}</span>
      {inactive && <Button variant="ghost" size="icon-xs" className="absolute top-2 right-2"
        aria-label={t('assets.hideTask', { name: task.name })} onClick={onHide}><XIcon /></Button>}
    </div>
    <div className="mt-2 flex items-center justify-between gap-2 px-1">
      <div className="min-w-0">
        <p className="truncate text-sm font-bold">{task.name}</p>
        <p role="status" className="text-xs text-muted-foreground">{t(labels[phase])}{percent && ' ' + percent}</p>
      </div>
      {retryTaskId && <Button variant="outline" size="sm" disabled={retrying} onClick={retry}>{t('assets.retryDownload')}</Button>}
    </div>
    <AssetMetadata source={assetSourceLabel(task.id, task, 'local', t)} size={formatBytes(task.byteLength)} />
    {retryTaskId && retryFailed && <p role="alert" className="mt-2 text-xs text-destructive">{t('assets.taskRetryFailed')}</p>}
  </li>;
}
