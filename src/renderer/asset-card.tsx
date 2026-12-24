import { Trash2Icon } from 'lucide-react';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogIconClose, DialogTitle, DialogTrigger } from './components/ui/dialog';
import { useLanguage } from './language';
import { assetFormatLabel, assetSavedLabel, assetSourceLabel, maxAssetNameLength, type LibraryAsset } from './asset-library';
import { renameStoredAsset } from './asset-storage';
import { InlineEditableName } from './inline-editable-name';

import { AssetThumbnail } from './asset-thumbnail';
import { AssetMetadata } from './asset-metadata';
import { formatBytes } from './lib/format-bytes';
import { PresetAssetPreview } from './preset-asset-preview';
import { AssetPreview } from './asset-preview';
import { CardSelectionMark } from './workspace-batch-actions';
import { WorkspaceCardMenu } from './workspace-card-menu';

export function AssetCard({ asset, now, selected, onToggle, onDelete, onRelink }: {
  asset: LibraryAsset;
  now: Date;
  selected?: boolean;
  onToggle: (id: string) => void;
  onRelink: () => void;
  onDelete: () => void;
}) {
  const { t, language } = useLanguage();
  const { cover } = asset;
  const isLight = asset.format === 'Light';
  const preset = isLight || asset.format === 'Studio';
  const source = asset.source === 'scene' ? t('assets.fromScene') : assetSourceLabel(asset.id, asset.generation, 'local', t);
  const size = formatBytes(asset.byteLength);
  const date = new Date(asset.savedAt);
  const dateText = date.toLocaleDateString(language);
  const details = [
    [t('assets.format'), assetFormatLabel(asset.format, t)],
    [t('assets.fileSize'), size],
    [t('assets.source'), source],
    [t('assets.savedOn'), dateText]
  ];
  return <li data-selected={selected || undefined} className="relative min-w-0 rounded-2xl border bg-card p-2.5 transition-colors hover:border-ring data-selected:border-primary data-selected:ring-1 data-selected:ring-primary">
    <AssetThumbnail asset={asset} />
    {selected !== undefined ? <>
      <button type="button" aria-pressed={selected} aria-label={t('assets.selectNamed', { name: asset.name })}
        className="absolute inset-0 z-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onToggle(asset.id)} />
      <CardSelectionMark selected={selected} />
    </> : <Dialog>
      <DialogTrigger render={<button type="button" />} aria-label={t('assets.previewNamed', { name: asset.name })}
        className="absolute inset-0 z-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      <DialogContent className="max-h-[90dvh] gap-4 overflow-auto rounded-2xl sm:max-w-[min(650px,94vw)]" showCloseButton={false}>
        <DialogTitle className="mb-3 pr-10 text-2xl font-bold wrap-anywhere">{asset.name}</DialogTitle>
        {preset ? <PresetAssetPreview id={asset.id} light={isLight}/> : <AssetPreview asset={asset} />}
        {!preset && !asset.byteLength && !cover && <Button variant="outline" onClick={onRelink}>{t('assets.selectFile')}</Button>}
        <DialogDescription className="text-base font-medium text-foreground wrap-anywhere">{asset.description}</DialogDescription>
        <dl className="mt-1 grid grid-flow-col grid-cols-2 grid-rows-[auto_auto] gap-x-4 gap-y-2 border-t pt-3 text-xs text-muted-foreground">
          {details.map(([label, value]) =>
            <div key={label} className="grid grid-cols-[80px_minmax(0,1fr)] items-baseline gap-x-1">
              <dt className="wrap-anywhere">{label}</dt>
              <dd className="min-w-0 wrap-anywhere text-foreground">{value}</dd>
            </div>)}
        </dl>
        <DialogIconClose className="bg-secondary" />
      </DialogContent>
    </Dialog>}
    <div className="workspace-card-info mt-2">
      <div className="px-1">
        {selected !== undefined ? <span className="block truncate text-sm font-bold">{asset.name}</span> : <InlineEditableName name={asset.name} placement="card" maxLength={maxAssetNameLength}
          renameLabel={t('assets.renameNamed', { name: asset.name })} inputLabel={t('assets.name')}
          errorLabel={t('assets.renameFailed')} saveName={value => renameStoredAsset(asset, value)} />}
        <time dateTime={asset.savedAt} className="text-xs tabular-nums text-muted-foreground">{assetSavedLabel(asset, now, language, t)}</time>
      </div>
      <AssetMetadata source={source} size={size} />
      {selected === undefined && <WorkspaceCardMenu name={asset.name}
        actions={[{ label: t('assets.delete'), icon: Trash2Icon, destructive: true, onSelect: onDelete }]} />}
    </div>
  </li>;
}
