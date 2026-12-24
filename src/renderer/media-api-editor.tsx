import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { EyeIcon, EyeOffIcon, KeyRoundIcon, LinkIcon } from 'lucide-react';
import { mediaDefault, mediaEndpoints, mediaProviders, type MediaConfiguration, type MediaKind, type MediaProfile, type MediaProvider } from '../shared/media-generation';
import { ApiConfigPanel, type EditorStatus, type DefaultModel } from './api-config-dialog';
import { Input } from './components/ui/input';
import { Label } from './components/ui/label';
import { Button } from './components/ui/button';
import { ModelAccess, type ModelControls } from './model-access';
import { GenerationModelRow, ManualModelButton, ModelPicker } from './gateway-model-picker';
import { useModelCatalog } from './use-model-catalog';
import { useFalInputs } from './use-fal-inputs';
import { ModelInputLabel } from './model-input-label';
import { SkillAccess } from './plugin-editor';
import type { Message } from './i18n/locale';
import { useLanguage } from './language';

function CustomMediaModels({ current, catalogButton, controls, onApply }: {
  current: Draft; catalogButton: RefObject<HTMLButtonElement | null>; controls: ModelControls; onApply: (models: string[], manualModels: string[]) => void;
}) {
  const { t } = useLanguage();
  const { provider, kind, hasKey } = current;
  const { open, openPicker, close, pendingKey, usingDraftKey, picker } = useModelCatalog({ kind, provider }, hasKey, current.key);
  const models = current.models.filter(id => !current.disabledModels?.includes(id));
  const falInputs = useFalInputs(kind, provider === 'Fal.ai' ? models : []);
  const byId = new Map(picker.catalog.map(model => [model.id, model]));
  function inputLabel(id: string) {
    const saved = usingDraftKey ? undefined : current.modelInputs?.[id];
    const entry = byId.get(id);
    const inputs = entry ? entry.inputs : saved;
    return <ModelInputLabel inputs={falInputs[id] ?? inputs} needsKey={picker.needsKey} />;
  }
  return <section className="mt-5 grid gap-3 border-t pt-5">
    <div className="api-model-tools flex flex-wrap items-center gap-2">
      <h4 className="mr-auto flex items-center gap-2 text-[15px] font-semibold">
        {t('api.availableModels')}<span className="api-model-count">{models.length}</span>
      </h4>
      <ManualModelButton provider={provider} models={models} catalog={picker.catalog} onAdd={id => onApply([...models, id], [id])} />
      <Button ref={catalogButton} type="button" variant="outline" onClick={openPicker}>{t('api.selectModels')}</Button>
    </div>
    <p className="text-xs text-muted-foreground">{t(pendingKey ? 'api.refreshWithKey' : 'api.customMediaInputs')}</p>
    {models.length ? <ul className="divide-y rounded-lg border">
      {models.map(id => <GenerationModelRow key={id} name={id}>
        {inputLabel(id)}
        <ModelAccess id={id} controls={controls} />
      </GenerationModelRow>)}
    </ul> : <p className="rounded-lg border p-5 text-center text-sm text-muted-foreground">{t('api.emptyModels')}</p>}
    {open && <ModelPicker {...picker} models={models} inputLabel={inputLabel} finalFocus={catalogButton}
      onApply={next => { onApply(next, []); close(); }} />}
  </section>;
}

type Draft = MediaProfile & { key: string; dirty: boolean; manualModels?: string[] };
type Choice = { source: MediaProvider; model: string };

export function MediaApiEditor({ kind, configuration, onStatusChange, onClose, onSaved }: {
  kind: MediaKind;
  configuration: MediaConfiguration;
  onStatusChange: (status: EditorStatus) => void;
  onClose: () => void;
  onSaved: (result: MediaConfiguration) => void;
}) {
  const { t } = useLanguage();
  const formId = useId();
  const [showKey, setShowKey] = useState(false);
  const catalogButton = useRef<HTMLButtonElement>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => mediaProviders.map(provider => ({
    kind, provider, enabled: false, hasKey: false, name: provider, vendor: provider, models: [],
    ...configuration.profiles.find(profile => profile.provider === provider && profile.kind === kind),
    key: '', dirty: false
  })));
  const initial = mediaDefault(configuration, kind);
  const [source, setSource] = useState<MediaProvider>(() => initial?.provider ?? mediaProviders[0]);
  const [choice, setChoice] = useState<Choice | undefined>(() => initial && { source: initial.provider, model: initial.model });
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<Message | null>(null);
  const choiceEdited = choice?.source !== initial?.provider || choice?.model !== initial?.model;
  const dirty = choiceEdited || drafts.some(item => item.dirty);
  useLayoutEffect(() => { onStatusChange({ dirty, saving }); }, [dirty, saving, onStatusChange]);
  const current = drafts.find(draft => draft.provider === source)!;
  const enabled = new Set(drafts.filter(draft => draft.enabled).map(draft => draft.provider));
  const defaultModels: DefaultModel<MediaProvider>[] = [];
  for (const draft of drafts) {
    if (!draft.enabled) continue;
    const disabledIds = new Set(draft.disabledModels);
    for (const model of draft.models) {
      if (!disabledIds.has(model)) defaultModels.push({ source: draft.provider, model });
    }
  }
  const selection = defaultModels.find(item => item.source === choice?.source && item.model === choice.model);

  function chooseDefault(next: Choice) {
    setIssue(null);
    setChoice(next);
  }
  function change(patch: Partial<Pick<Draft, 'key' | 'enabled' | 'name' | 'vendor' | 'models' | 'manualModels' | 'disabledModels'>>) {
    setIssue(null);
    setDrafts(items => items.map(d => d.provider === source ? { ...d, ...patch, dirty: true } : d));
  }
  function selectSource(next: MediaProvider) {
    setSource(next);
    setShowKey(false);
    setIssue(null);
  }
  function changeAccess(value: boolean) {
    setIssue(null);
    const first = current.models.find(id => !current.disabledModels?.includes(id));
    if (value && !current.hasKey && !current.key.trim()) {
      setIssue('api.requireKey');
      document.getElementById('media-api-key')?.focus();
      return;
    }
    if (value && !first) {
      setIssue('api.requireModel');
      catalogButton.current?.focus();
      return;
    }
    if (value && !enabled.size && first) chooseDefault({ source, model: first });
    if (!value && choice?.source === source) setChoice(undefined);
    change({ enabled: value });
  }
  const controls: ModelControls = {
    active: enabled.has(source),
    selected: selection && choice?.source === source ? choice.model : undefined,
    onDefault: model => chooseDefault({ source, model })
  };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || (enabled.size > 0 && !selection)) return;
    const changed = drafts.filter(d => d.dirty);
    for (const draft of changed) {
      if (!draft.enabled) continue;
      const issue = !draft.name.trim() ? 'api.requireDisplayName' : !draft.hasKey && !draft.key.trim() ? 'api.requireKey'
        : !draft.models.length ? 'api.requireModel' : null;
      if (issue) {
        selectSource(draft.provider);
        setIssue(issue);
        requestAnimationFrame(() => {
          if (issue === 'api.requireModel') catalogButton.current?.focus();
          else document.getElementById(issue === 'api.requireKey' ? 'media-api-key' : 'media-name')?.focus();
        });
        return;
      }
    }
    setSaving(true);
    try {
      const changes = changed.map(({ kind, provider, enabled, name, vendor, models, manualModels, disabledModels, key }) =>
        ({ kind, provider, enabled, name, vendor, models, manualModels, disabledModels: disabledModels ?? [], key: key.trim() || undefined }));
      const target = selection ? { provider: selection.source, model: selection.model } : null;
      onSaved(await window.studio.saveMediaConfiguration(changes, { kind, target }));
      onClose();
    } catch (failure) {
      setIssue(failure instanceof Error && failure.message.includes('SECURE_STORAGE_UNAVAILABLE') ? 'api.secureStorageRequired' : 'api.saveFailed');
    } finally { setSaving(false); }
  }
  return <ApiConfigPanel<MediaProvider> service={kind}
    formId={formId} providers={mediaProviders} enabledSources={enabled} source={source}
    onClose={onClose} onSourceChange={selectSource} saving={saving} error={issue}
    access={<SkillAccess enabled={current.enabled} onChange={changeAccess} />}
    selection={selection} defaultModels={defaultModels} onChooseDefault={chooseDefault}>
    <form id={formId} onSubmit={save}>
      <div className="api-fields">
        <div><Label htmlFor="media-name">{t('api.displayName')}</Label>
          <Input id="media-name" value={current.name} maxLength={200} onChange={e => change({ name: e.target.value })} /></div>
        <div><Label htmlFor="media-vendor">{t('api.providerName')}<span className="api-optional">{t('api.optional')}</span></Label>
          <Input id="media-vendor" value={current.vendor} maxLength={200} onChange={e => change({ vendor: e.target.value })} /></div>
        <div className="col-span-full"><Label htmlFor="media-endpoint">{t('api.endpoint')}</Label>
          <div className="api-input-wrap"><LinkIcon /><Input id="media-endpoint" readOnly value={mediaEndpoints[current.provider]} /></div></div>
        <div className="col-span-full"><Label htmlFor="media-api-key">{t('api.key')}</Label>
          <div className="api-input-wrap"><KeyRoundIcon /><Input id="media-api-key" type={showKey ? 'text' : 'password'}
            value={current.key} autoComplete="off" spellCheck={false} maxLength={8192} placeholder={current.hasKey ? '••••••••••••' : undefined}
            onChange={e => change({ key: e.target.value })} />
            <ViewportTooltip label={t(showKey ? 'api.hideKey' : 'api.showKey')}>
              <Button type="button" size="icon-sm" variant="ghost" className="api-reveal" disabled={!current.key}
                aria-pressed={showKey} aria-label={t(showKey ? 'api.hideKey' : 'api.showKey')} onClick={() => setShowKey(!showKey)}>
                {showKey ? <EyeOffIcon /> : <EyeIcon />}
              </Button>
            </ViewportTooltip>
          </div>
          <small>{t(current.hasKey ? 'api.savedKeyHint' : 'api.keyCleared')}</small>
        </div>
      </div>
      <CustomMediaModels key={current.provider} current={current} catalogButton={catalogButton} controls={controls}
        onApply={(models, added) => {
          if (choice?.source === source && !models.includes(choice.model)) setChoice(undefined);
          const manual = new Set([...(current.manualModels ?? []), ...added]);
          change({ models, manualModels: models.filter(id => manual.has(id)), disabledModels: [], enabled: models.length > 0 && current.enabled });
        }} />
    </form>
  </ApiConfigPanel>;
}
