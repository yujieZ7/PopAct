import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { BoxIcon, RefreshCwIcon } from 'lucide-react';
import { addedModels, falEndpointMode,
  type ConfigurableGenerationProvider, type GatewayModel, type GenerationProfile, type ModelInputSupport } from '../shared/generation-profiles';
import { validManualModelId, type MediaProvider } from '../shared/media-generation';
import { useModelCatalog } from './use-model-catalog';
import { useFalInputs } from './use-fal-inputs';
import { ModelInputLabel } from './model-input-label';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from './components/ui/dialog';
import { Input } from './components/ui/input';
import type { Message } from './i18n/locale';
import { useLanguage } from './language';
import { ModelAccess, type ModelControls } from './model-access';

interface ModelFieldsProps {
  apiKey: string;
  controls: ModelControls;
  catalogButton: RefObject<HTMLButtonElement | null>;
  profile: GenerationProfile & { provider: ConfigurableGenerationProvider };
  onChange: (models: string[], inputs?: GenerationProfile['modelInputs']) => void;
}

export function ManualModelButton({ provider, models, catalog, onAdd }: {
  provider: MediaProvider | ConfigurableGenerationProvider;
  models: string[];
  catalog: GatewayModel[];
  onAdd: (id: string) => void;
}) {
  const { t } = useLanguage();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState<Message | null>(null);
  function add() {
    const entered = value?.trim();
    if (!entered) return;
    const matches = (id: string) => id.toLowerCase() === entered.toLowerCase();
    const id = catalog.find(item => item.id === entered)?.id ?? catalog.find(item => matches(item.id))?.id ?? entered;
    if (models.some(matches)) {
      setError('api.duplicateModel');
    } else if (!validManualModelId(provider, id)) {
      setError(provider === 'Fal.ai' ? 'api.invalidFalModelId' : 'api.invalidModelId');
    } else {
      onAdd(id);
      setValue(null);
      return;
    }
    input.current?.focus();
  }
  return <>
    <Button ref={trigger} type="button" variant="outline" onClick={() => { setValue(''); setError(null); }}>
      {t('api.addById')}
    </Button>
    {value !== null && <Dialog open onOpenChange={open => { if (!open) setValue(null); }}>
      <DialogContent initialFocus={input} finalFocus={trigger} className="gap-4 rounded-2xl">
        <DialogTitle>{t('api.addById')}</DialogTitle>
        <div className="grid gap-2">
          <Input ref={input} aria-label={t('api.enterModelId')} placeholder={t('api.enterModelId')}
            value={value} aria-invalid={!!error} autoComplete="off" spellCheck={false}
            onChange={event => { setValue(event.target.value); setError(null); }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              add();
            }} />
          {error && <span role="alert" className="text-xs text-destructive">{t(error)}</span>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setValue(null)}>{t('common.cancel')}</Button>
          <Button type="button" disabled={!value.trim()} onClick={add}>{t('api.addModel')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>;
}

export function ModelPicker({ models, catalog, inputLabel, needsKey, loading, error, refresh, loadMore, finalFocus, onClose, onApply }: {
  models: string[];
  catalog: GatewayModel[];
  inputLabel: (id: string) => ReactNode;
  needsKey?: boolean;
  loading: boolean;
  error: Message | null;
  refresh?: () => void;
  loadMore?: () => void;
  finalFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onApply: (models: string[]) => void;
}) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState(() => new Set(models));
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const all = new Map<string, GatewayModel>();
  for (const model of catalog) all.set(model.id, model);
  for (const id of [...models, ...selected]) {
    if (!all.has(id)) all.set(id, { id });
  }
  const term = query.trim().toLowerCase();
  const eligible = [...all.values()];
  const visible = eligible.filter(model => (!onlySelected || selected.has(model.id)) &&
    (model.id.toLowerCase().includes(term) || model.owner?.toLowerCase().includes(term)));
  // Pages are independent of the query. Filter each one locally and reuse it across searches.
  const searchAll = !!term && !onlySelected;
  const searching = searchAll && !error && (loading || !!loadMore);
  useEffect(() => {
    if (searchAll && !loading && !error) loadMore?.();
  }, [searchAll, loading, error, loadMore]);

  const notice = searching ? t('api.searchingModels')
    : loading ? t('api.fetchingModels')
    : needsKey ? t('api.refreshAfterKey')
    : !visible.length ? t('api.noMatchingModels') : null;

  function check(ids: string[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent initialFocus={search} finalFocus={finalFocus} showCloseButton={false}
      className="flex h-[min(560px,86dvh)] flex-col gap-4 rounded-2xl sm:max-w-xl">
      <div className="flex items-center gap-2">
        <DialogTitle className="shrink-0">{t('api.selectModels')}</DialogTitle>
        {!loading && error
          ? <span role="alert" className="ml-auto text-right text-xs text-destructive">{t(error)}</span>
          : <span role="status" className="ml-auto text-right text-xs text-muted-foreground">{notice}</span>}
        <ViewportTooltip label={t('api.refreshModels')}>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('api.refreshModels')}
            disabled={!refresh || loading} onClick={refresh}>
            <RefreshCwIcon className={loading ? 'animate-spin' : ''} />
          </Button>
        </ViewportTooltip>
      </div>
      <Input ref={search} type="search" className="rounded-lg" aria-label={t('api.searchModels')} placeholder={t('api.searchModels')}
        value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="mr-auto" aria-live="polite">{t('api.selectedCount', { selected: selected.size, total: eligible.length })}</span>
        <Button type="button" variant="ghost" size="sm" disabled={searching || !visible.some(m => !selected.has(m.id))}
          onClick={() => check(visible.map(m => m.id), true)}>{t('common.selectAll')}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={searching || !visible.some(m => selected.has(m.id))}
          onClick={() => check(visible.map(m => m.id), false)}>{t('api.deselectAll')}</Button>
        <label className="flex items-center gap-2"><input type="checkbox" checked={onlySelected}
          onChange={event => setOnlySelected(event.target.checked)} />{t('api.selectedOnly')}</label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border" aria-busy={loading || searching}>
        {visible.map(model => <label key={model.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2.5 last:border-0 hover:bg-muted">
          <input type="checkbox" checked={selected.has(model.id)} onChange={event => check([model.id], event.target.checked)} />
          <span className="min-w-0 flex-1 break-all">{model.id}</span>
          {inputLabel(model.id)}
          {model.owner && <span className="max-w-1/3 truncate text-xs text-muted-foreground">{model.owner}</span>}
        </label>)}
        {!searchAll && loadMore && <Button type="button" variant="ghost" disabled={loading} onClick={loadMore}>{t('api.moreModels')}</Button>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="button" onClick={() => onApply([...selected])}>{t('api.apply')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function GenerationModelRow({ name, children }: { name: string; children: ReactNode }) {
  return <li className="flex flex-wrap items-center gap-3 px-3 py-2.5">
    <span className="flex min-w-0 flex-[1_1_9rem] items-center gap-2 break-all text-[13px] font-medium">
      <BoxIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground max-sm:hidden" />{name}
    </span>
    {children}
  </li>;
}

export function GenerationModelFields({ profile, apiKey, catalogButton, onChange, controls }: ModelFieldsProps) {
  const { t } = useLanguage();
  const { open, openPicker, close, pendingKey, picker } = useModelCatalog(
    { kind: '3d', provider: profile.provider, profileId: profile.id }, !!profile.hasKey, apiKey);
  const models = addedModels(profile).filter(id => !profile.disabledModels?.includes(id));
  const falInputs = useFalInputs('3d', profile.provider === 'Fal.ai' ? models : []);
  const byId = new Map(picker.catalog.map(model => [model.id, model]));
  function fixedInput(id: string) {
    const input = byId.get(id)?.input;
    if (input === 'text' || input === 'image') return input;
    if (profile.provider === 'Fal.ai') return falEndpointMode(id);
    if (profile.provider === '火山方舟') return 'image';
  }
  function inputLabel(id: string, preview = false) {
    const saved = profile.modelInputs?.[id];
    const restricted = saved === 'image' || saved === 'text' ? saved : undefined;
    // The installed row reflects the actual route. The picker previews refreshed capabilities.
    const effective = preview && byId.get(id)?.input ? fixedInput(id) : restricted ?? fixedInput(id);
    return <ModelInputLabel inputs={effective ? undefined : byId.get(id)?.inputs ?? falInputs[id]}
      adapterInput={effective} needsKey={picker.needsKey} />;
  }
  function apply(next: string[], refresh = false) {
    const inputs: Record<string, ModelInputSupport> = Object.create(null);
    for (const id of next) {
      const support = refresh && byId.get(id)?.input ? fixedInput(id) : profile.modelInputs?.[id] ?? fixedInput(id);
      if (support) inputs[id] = support;
    }
    onChange(next, Object.keys(inputs).length ? inputs : undefined);
    close();
  }
  return <section className="grid gap-3">
    <div className="api-model-tools flex flex-wrap items-center gap-2">
      <h4 className="mr-auto flex items-center gap-2 text-[15px] font-semibold">
        {t('api.availableModels')}<span className="api-model-count">{models.length}</span>
      </h4>
      <ManualModelButton provider={profile.provider} models={models} catalog={picker.catalog} onAdd={id => apply([...models, id])} />
      <Button ref={catalogButton} type="button" variant="outline" onClick={openPicker}>
        {t('api.selectModels')}</Button>
    </div>
    {pendingKey && <p className="text-xs text-muted-foreground">{t('api.refreshWithKey')}</p>}
    {models.length > 0 ?
      <ul className="divide-y rounded-lg border">
        {models.map(model => <GenerationModelRow key={model} name={model}>
          {inputLabel(model)}
          <ModelAccess id={model} controls={controls} />
        </GenerationModelRow>)}
      </ul>
      : <p className="rounded-lg border p-5 text-center text-sm text-muted-foreground">{t('api.emptyModels')}</p>}
    {open && <ModelPicker {...picker} models={models} inputLabel={id => inputLabel(id, true)} finalFocus={catalogButton} onApply={next => apply(next, true)} />}
  </section>;
}
