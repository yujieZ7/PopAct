import { useEffect, useMemo, useRef, useState } from 'react';
import { Empty } from './components/ui/empty';
import { changeStoredAsset, storedAssets, subscribeAssets } from './asset-storage';
import { Tooltip } from '@base-ui/react/tooltip';
import { PlusIcon } from 'lucide-react';
import { AssetCard } from './asset-card';
import type { GeneratingAsset } from '../shared/model-library';
import { canHideGeneration, GeneratingAssetCard } from './generating-asset-card';
import { readPreference, savePreference } from './lib/preferences';
import { acceptedFiles, assetFormatLabel, assetFromFile, maxAssetBytes, maxAssetMiB, type AssetFormat, type LibraryAsset } from './asset-library';
import { Button } from './components/ui/button';
import { SidebarInset } from './components/ui/sidebar';
import { useLanguage } from './language';
import { useCardSelection, WorkspaceBatchActions } from './workspace-batch-actions';
import { WorkspaceDeleteDialog } from './workspace-delete-dialog';
import { WorkspacePageHeader, WorkspaceTabs } from './workspace-page-header';
import { TabsRoot, TabsPanel } from './components/ui/tabs';
import { useCardClock } from './use-card-clock';

type Card = { key: string; time: number } & ({ kind: 'asset'; asset: LibraryAsset } | { kind: 'task'; task: GeneratingAsset });
type Status = 'assets.sizeLimit' | 'assets.invalidFile' | 'assets.importingModel' | 'assets.catalogSaveFailed' | 'assets.unsupportedFormat';
const formats: (AssetFormat | 'assets.all')[] = ['assets.all', 'Mesh', '3DGS', 'Light', 'Studio'];
const emptyTitles = {
  'assets.all': 'assets.emptyLocal',
  Mesh: 'assets.emptyMeshModels',
  '3DGS': 'assets.empty3DGSModels',
  Light: 'assets.emptyLights',
  Studio: 'assets.emptyStudioModels'
} as const;

export default function AssetsPage() {
  const { t } = useLanguage();
  const [format, setFormat] = useState<AssetFormat | 'assets.all'>('assets.all');
  const [search, setSearch] = useState('');
  const [localAssets, setLocalAssets] = useState<LibraryAsset[]>([]);
  const selection = useCardSelection();
  const { selectedIds, setSelectedIds } = selection;
  const selectedAssets = selectedIds ? localAssets.filter(asset => selectedIds.has(asset.id)) : [];
  const [deleteTarget, setDeleteTarget] = useState<{ assets: LibraryAsset[]; trigger: HTMLButtonElement } | null>(null);
  const timestamps = useMemo(() => localAssets.map(asset => Date.parse(asset.savedAt)), [localAssets]);
  const now = useCardClock(timestamps);
  const [status, setStatus] = useState<Status | null>(null);
  const [importing, setImporting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [generation, setGeneration] = useState<{ tasks: GeneratingAsset[]; failed: boolean }>();
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const tasks = await window.studio.listGeneratingAssets();
        if (current === revision) setGeneration({ failed: false, tasks: tasks.filter(task =>
          !canHideGeneration(task.phase) || !readPreference('studio.hidden-generation.' + task.id)) });
      } catch {
        if (current === revision) setGeneration(last => ({
          tasks: last?.tasks ?? [], failed: true
        }));
      }
    }
    const unsubscribe = window.studio.onGeneratingAssetsChanged(refresh);
    void refresh();
    return () => { ++revision; unsubscribe(); };
  }, [reload]);
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeAssets(setLocalAssets);
    setLoading(true);
    setLoadFailed(false);
    storedAssets().then(assets => { if (active) setLocalAssets(assets); })
      .catch(() => { if (active) setLoadFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; unsubscribe(); };
  }, [reload]);
  const repair = useRef<LibraryAsset | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const scenePreset = format === 'Light' || format === 'Studio';
  const query = search.trim().toLocaleLowerCase();
  const cards: Card[] = localAssets.map(asset => ({
    kind: 'asset', key: asset.generation?.id ?? asset.id, asset, time: asset.generation?.startedAt ?? Date.parse(asset.savedAt)
  }));
  const stored = new Set(localAssets.flatMap(asset => asset.generation ? [asset.id, asset.generation.id] : [asset.id]));
  const tasks = generation?.tasks ?? [];
  for (const task of tasks) {
    if (stored.has(task.id) || (task.expectedAssetId && stored.has(task.expectedAssetId))) continue;
    if (canHideGeneration(task.phase) && hidden.has(task.id)) continue;
    cards.push({ kind: 'task', key: task.id, task, time: task.startedAt ?? 0 });
  }
  if (tasks.length || localAssets.some(asset => asset.generation)) cards.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key));
  const matches = cards.filter(card => {
    const item = card.kind === 'task' ? { name: card.task.name, format: 'Mesh' } : card.asset;
    return (format === 'assets.all' || item.format === format) && item.name.toLocaleLowerCase().includes(query);
  });

  function hideTask(id: string) {
    savePreference('studio.hidden-generation.' + id, '1');
    setHidden(previous => new Set(previous).add(id));
  }

  function chooseFile(asset: LibraryAsset | null = null) {
    repair.current = asset;
    fileInput.current?.click();
  }

  async function importFile(file?: File) {
    const original = repair.current;
    repair.current = null;
    if (!file || importing) return;
    if (file.size > maxAssetBytes) return setStatus('assets.sizeLimit');
    const asset = assetFromFile(file.name);
    if (!asset || (original && original.format !== asset.format)) return setStatus('assets.unsupportedFormat');
    setImporting(true);
    setStatus('assets.importingModel');
    let cover: string;
    try {
      const { createAssetCover } = await import('./asset-renderer');
      cover = await createAssetCover(file, asset.format);
    } catch { setImporting(false); setStatus('assets.invalidFile'); return; }
    try {
      const entry = { ...(original ?? asset), cover };
      await changeStoredAsset(entry.id, { asset: entry, file, repair: !!original });
      setFormat('assets.all');
      setSearch('');
      setStatus(null);
    } catch { setStatus('assets.catalogSaveFailed'); }
    finally { setImporting(false); }
  }

  async function deleteAsset(id: string) {
    try { await changeStoredAsset(id); setStatus(null); }
    catch { setStatus('assets.catalogSaveFailed'); }
  }

  const uploadHint = t('assets.uploadHint', { limit: maxAssetMiB });
  const batchActions = <WorkspaceBatchActions selection={selection} variant="ghost"
    visibleIds={matches.flatMap(card => card.kind === 'asset' ? [card.asset.id] : [])}
    selectedCount={selectedAssets.length} countLabel={t('assets.selectedCount', { count: selectedAssets.length })}
    disabled={loading || loadFailed || importing} hasItems={!!localAssets.length}
    onDelete={trigger => setDeleteTarget({ assets: selectedAssets, trigger })} />;
  const uploadAction = !selectedIds && <Tooltip.Provider><Tooltip.Root>
    <Tooltip.Trigger render={<Button className="shrink-0" disabled={loading || loadFailed || importing} />} onClick={() => chooseFile()}>
      <PlusIcon />{t('assets.uploadModel')}
    </Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Positioner sideOffset={5} className="z-50"><Tooltip.Popup className="rounded-md bg-foreground px-3 py-2 text-xs text-background">{uploadHint}</Tooltip.Popup></Tooltip.Positioner></Tooltip.Portal>
  </Tooltip.Root></Tooltip.Provider>;

  return <SidebarInset className="workspace-page workspace-list-page block">
    <TabsRoot value={format} onValueChange={value => {
      const next = formats.find(option => option === value);
      if (next) setFormat(next);
    }}>
      <WorkspacePageHeader title={t('navigation.assets')} description={t('assets.libraryDescription')}
        actions={uploadAction} listActions={batchActions}
        search={{ label: t('assets.search'), value: search, onChange: setSearch }}>
        <WorkspaceTabs label={t('assets.format')} options={formats.map(option => ({
          value: option, label: option === 'assets.all' ? t(option) : assetFormatLabel(option, t)
        }))} />
      </WorkspacePageHeader>
      <input hidden type="file" ref={fileInput} accept={acceptedFiles} onChange={event => {
        void importFile(event.target.files?.[0]);
        event.target.value = '';
      }} />
      <TabsPanel value={format}>
        {status && <p role="status" className="mb-3 text-sm">{t(status, { limit: maxAssetMiB })}</p>}
        {generation?.failed && <div role="status" className="mb-3 flex items-center gap-2 text-sm">
          {t('assets.taskListFailed')}<Button variant="outline" size="sm" onClick={() => setReload(value => value + 1)}>{t('common.retry')}</Button>
        </div>}
        {loading || (!loadFailed && !cards.length && !generation) ? <p role="status">{t('assets.loading')}</p>
          : loadFailed ? <Empty title={t('assets.libraryLoadFailed')}><Button onClick={() => setReload(value => value + 1)}>{t('common.retry')}</Button></Empty>
          : matches.length ? <ul className="workspace-card-grid">
            {matches.map(card => card.kind === 'task'
              ? <GeneratingAssetCard key={card.key} task={card.task} onHide={() => hideTask(card.task.id)} />
              : <AssetCard key={card.key} asset={card.asset} now={now}
                selected={selectedIds?.has(card.asset.id)} onToggle={selection.toggleCard}
                onRelink={() => chooseFile(card.asset)} onDelete={() => void deleteAsset(card.asset.id)} />)}
          </ul> : <Empty title={t(query ? 'assets.noResults' : emptyTitles[format])}>
            {format === 'assets.all' && !query && <p className="text-sm text-muted-foreground">{t('assets.emptyLocalHint', {
              upload: t('assets.uploadModel'), save: t('assets.saveSelection')
            })}</p>}
            {scenePreset && !query && <p className="text-sm text-muted-foreground">{t(format === 'Light' ? 'assets.saveLightHint' : 'assets.saveStudioModelHint', {
              action: t('assets.saveSelection')
            })}</p>}
          </Empty>}
      </TabsPanel>
    </TabsRoot>
    {deleteTarget && <WorkspaceDeleteDialog items={deleteTarget.assets} trigger={deleteTarget.trigger}
      title={t('assets.delete')} confirmOne="assets.confirmDelete" confirmMany="assets.confirmDeleteSelected"
      errorLabel={t('assets.catalogSaveFailed')} onDelete={changeStoredAsset}
      onClose={deleted => {
        setDeleteTarget(null);
        if (deleted) setSelectedIds(null);
      }} />}
  </SidebarInset>;
}
