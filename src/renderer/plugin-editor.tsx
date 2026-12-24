import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { EyeIcon, EyeOffIcon, KeyRoundIcon, LinkIcon } from 'lucide-react';
import { ModelAccess, type ModelControls } from './model-access';
import { Button } from './components/ui/button';
import { ApiConfigPanel, type EditorStatus, type ApiSource, type DefaultModel } from './api-config-dialog';
import { Input } from './components/ui/input';
import { Label } from './components/ui/label';
import { Select } from './components/ui/select';
import { Switch } from './components/ui/switch';
import type { Message } from './i18n/locale';
import { useLanguage } from './language';
import { blankProfile, type PluginSettings, type Profile } from './plugin-settings';
import { GenerationModelFields } from './gateway-model-picker';
import type { publicServices } from './public-services';
import { addedModels, enabledGenerationIds, configurableGenerationProviders, isConfigurableGenerationProfile,
  type GenerationAccess, type GenerationProfileBatch, type ConfigurableGenerationProvider } from '../shared/generation-profiles';

interface EditorProps {
  capability: (typeof publicServices)[number];
  settings: PluginSettings;
  onStatusChange: (status: EditorStatus) => void;
  onClose: () => void;
  onSave: (batch: GenerationProfileBatch) => Promise<boolean>;
}

export function SkillAccess({ enabled, label, onChange }: {
  enabled: boolean;
  label?: string;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useLanguage();
  return <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
    <span>{t(enabled ? 'api.skillsEnabled' : 'api.skillsDisabled')}</span>
    <Switch checked={enabled} onCheckedChange={onChange} aria-label={label ?? t('api.skillAccess')} className="cursor-pointer" />
  </div>;
}

function initialAccess(settings: PluginSettings, id: string): GenerationAccess {
  if (enabledGenerationIds(settings).includes(id)) return settings.defaultId === id ? 'default' : 'enabled';
  return 'disabled';
}

type NativeProfile = Profile & { provider: ConfigurableGenerationProvider };
interface Draft { profile: NativeProfile; access: GenerationAccess; key?: string; dirty?: boolean }
interface ProfileIssue { message: Message; field?: 'plugin-name' | 'plugin-endpoint' | 'plugin-key' }
function hasSavedKey(settings: PluginSettings, profile: NativeProfile) {
  const saved = settings.profiles.find(item => item.id === profile.id);
  return !!saved?.hasKey && saved.provider === profile.provider && saved.endpoint === profile.endpoint;
}

function validateProfile(settings: PluginSettings, item: Draft, requireComplete: boolean): ProfileIssue | undefined {
  const { profile, key } = item;
  if (requireComplete && !profile.name.trim()) return { message: 'api.requireDisplayName', field: 'plugin-name' };
  if (!isConfigurableGenerationProfile(profile)) {
    return { message: 'api.invalidEndpoint', field: 'plugin-endpoint' };
  }
  if (requireComplete && !hasSavedKey(settings, profile) && !key?.trim()) {
    return { message: 'api.requireKey', field: 'plugin-key' };
  }
  if (requireComplete && !profile.model.trim()) return { message: 'api.requireModel' };
}

export function PluginEditor({ capability, settings, onStatusChange, onClose, onSave }: EditorProps) {
  const { t } = useLanguage();
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    const saved = settings.profiles.filter(isConfigurableGenerationProfile);
    if (saved.length) return saved.map(profile => ({ profile, access: initialAccess(settings, profile.id) }));
    const provider = configurableGenerationProviders[0];
    return [{ profile: { ...blankProfile(provider), provider, id: crypto.randomUUID(), name: provider }, access: 'disabled' }];
  });
  const [activeId, setActiveId] = useState(() => (drafts.find(item => item.access === 'default') ?? drafts[0]).profile.id);
  const lastProfile = useRef(new Map<ConfigurableGenerationProvider, string>());
  const catalogButton = useRef<HTMLButtonElement>(null);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<Message | null>(null);
  const [profileIssue, setProfileIssue] = useState<ProfileIssue>();
  const [saving, setSaving] = useState(false);
  const dirty = drafts.some(item => item.dirty);
  useLayoutEffect(() => { onStatusChange({ dirty, saving }); }, [dirty, saving, onStatusChange]);
  const selected = drafts.find(item => item.profile.id === activeId)!;
  const draft = selected.profile;
  const apiKey = selected?.key ?? '';
  const source = draft.provider;
  const available = drafts.filter(item => item.profile.provider === source);
  const enabledSources = new Set<ApiSource>(drafts.filter(item => item.access !== 'disabled').map(item => item.profile.provider));
  const chosen = drafts.find(item => item.access === 'default')?.profile;
  const defaultModels: DefaultModel<ConfigurableGenerationProvider>[] = [];
  for (const { profile, access } of drafts) {
    if (access === 'disabled') continue;
    const disabled = new Set(profile.disabledModels);
    for (const model of addedModels(profile)) {
      if (!disabled.has(model)) defaultModels.push({
        source: profile.provider, model, profileId: profile.id, profileName: profile.name.trim()
      });
    }
  }
  const selection = defaultModels.find(item => item.profileId === chosen?.id && item.model === chosen?.model);
  const hasBoundKey = hasSavedKey(settings, draft);
  const nameInvalid = profileIssue?.field === 'plugin-name';
  const endpointInvalid = profileIssue?.field === 'plugin-endpoint';
  const keyInvalid = profileIssue?.field === 'plugin-key';

  function clearFeedback() {
    setError(null);
    setProfileIssue(undefined);
  }
  function selectProfile(profile: NativeProfile) {
    lastProfile.current.set(profile.provider, profile.id);
    setShowKey(false);
    clearFeedback();
    setActiveId(profile.id);
  }
  function selectSource(next: ApiSource) {
    if (next === source) return;
    lastProfile.current.set(draft.provider, draft.id);
    const lastId = lastProfile.current.get(next);
    const profile = drafts.find(item => item.profile.id === lastId)?.profile ??
      drafts.find(item => item.profile.provider === next && item.access === 'default')?.profile ??
      drafts.find(item => item.profile.provider === next)?.profile;
    if (profile) {
      selectProfile(profile);
      return;
    }
    const initial = { ...blankProfile(next), provider: next, id: crypto.randomUUID(), name: next };
    setDrafts(items => [...items, { profile: initial, access: 'disabled' }]);
    selectProfile(initial);
  }
  function editProfile(patch: Partial<NativeProfile>) {
    clearFeedback();
    setDrafts(items => items.map(item => item.profile.id === activeId ? {
      ...item,
      profile: { ...item.profile, ...patch },
      dirty: true
    } : item));
  }
  function editKey(key: string) {
    clearFeedback();
    setDrafts(items => items.map(item => item.profile.id === activeId ? { ...item, key, access: 'disabled', dirty: true } : item));
  }
  function changeAccess(enabled: boolean) {
    clearFeedback();
    if (enabled) {
      const issue = validateProfile(settings, selected, true);
      if (issue) {
        showIssue(issue);
        return;
      }
    }
    if (enabled && !enabledSources.size) {
      chooseDefault(draft.model);
      return;
    }
    const access = enabled ? 'enabled' : 'disabled';
    setDrafts(items => items.map(item => item.profile.id === activeId ? { ...item, access, dirty: true } : item));
  }
  function chooseDefault(id: string, profileId = activeId) {
    clearFeedback();
    setDrafts(items => items.map(item => {
      if (item.profile.id === profileId) {
        const models = [id, ...addedModels(item.profile).filter(model => model !== id)];
        return { ...item, profile: { ...item.profile, models, model: id }, access: 'default', dirty: true };
      }
      return item.access === 'default' ? { ...item, access: 'enabled', dirty: true } : item;
    }));
  }
  function updateModels(models: string[], modelInputs: Profile['modelInputs']) {
    clearFeedback();
    const model = models.includes(draft.model) ? draft.model : models[0] ?? '';
    const ordered = model ? [model, ...models.filter(id => id !== model)] : [];
    setDrafts(items => items.map(item => {
      if (item.profile.id !== activeId) return item;
      const access = !models.length ? 'disabled' : item.access === 'default' && model !== draft.model ? 'enabled' : item.access;
      return { ...item, dirty: true, access, profile: {
        ...item.profile, model, models: ordered, modelInputs, disabledModels: []
      } };
    }));
  }
  const controls: ModelControls = {
    active: selected.access !== 'disabled',
    selected: selected.access === 'default' ? selected.profile.model : undefined,
    onDefault: chooseDefault
  };
  function showIssue(issue: ProfileIssue) {
    setProfileIssue(issue);
    requestAnimationFrame(() => {
      if (issue.field) form.current?.querySelector<HTMLInputElement>('#' + issue.field)?.focus();
      else catalogButton.current?.focus();
    });
  }
  function issueMessage(field?: ProfileIssue['field']) {
    if (!profileIssue || profileIssue.field !== field) return null;
    return <p id={field && `${field}-error`} role="alert" className="mt-1.5 text-xs text-destructive">
      {t(profileIssue.message)}
    </p>;
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || (enabledSources.size > 0 && !selection)) return;
    const changed = drafts.filter(item => item.dirty);
    for (const item of changed) {
      const issue = validateProfile(settings, item, item.access !== 'disabled');
      if (issue) {
        if (item.profile.id !== activeId) selectProfile(item.profile);
        showIssue(issue);
        return;
      }
    }
    setSaving(true); clearFeedback();
    try {
      const saved = await onSave({
        profiles: changed.map(({ profile, key, access }) => ({ profile, key: key?.trim() || undefined, access })),
      });
      if (saved) onClose();
      else setError('api.saveFailed');
    } catch (failure) {
      setError(failure instanceof Error && failure.message.includes('SECURE_STORAGE_UNAVAILABLE')
        ? 'api.secureStorageRequired' : 'api.saveFailed');
    } finally { setSaving(false); }
  }

  return <ApiConfigPanel<ConfigurableGenerationProvider> service={capability.id} providers={configurableGenerationProviders}
    source={source} enabledSources={enabledSources} onSourceChange={selectSource} onClose={onClose}
    saving={saving} formId={formId} error={error}
    access={<SkillAccess enabled={selected.access !== 'disabled'} onChange={changeAccess} />}
    selection={selection} defaultModels={defaultModels}
    onChooseDefault={item => { if (item.profileId) chooseDefault(item.model, item.profileId); }}>
    <form key={activeId} ref={form} id={formId} onSubmit={submit} noValidate>
      <div className="api-fields">
        {available.length > 1 && <div className="col-span-full">
          <Label htmlFor="plugin-profile">{t('api.selectConfig')}</Label>
          <Select id="plugin-profile" label={t('api.selectConfig')} variant="field" className="api-select h-[39px]" value={draft.id}
            onChange={id => {
              const profile = available.find(item => item.profile.id === id)?.profile;
              if (profile && id !== activeId) selectProfile(profile);
            }}
            items={available.map(({ profile }) => ({ value: profile.id, label: profile.name.trim() || profile.provider }))} />
        </div>}
        <div><Label htmlFor="plugin-name">{t('api.displayName')}</Label>
          <Input id="plugin-name" value={draft.name} required maxLength={200}
            aria-invalid={nameInvalid || undefined} aria-describedby={nameInvalid ? 'plugin-name-error' : undefined}
            onChange={e => editProfile({ name: e.target.value })} />
          {issueMessage('plugin-name')}
        </div>
        <div><Label htmlFor="plugin-vendor">{t('api.providerName')}<span className="api-optional">{t('api.optional')}</span></Label>
          <Input id="plugin-vendor" value={draft.vendor} maxLength={200} onChange={e => editProfile({ vendor: e.target.value })} /></div>
        <div className="col-span-full"><Label htmlFor="plugin-endpoint">{t('api.endpoint')}</Label>
          <div className="api-input-wrap"><LinkIcon /><Input id="plugin-endpoint" type="url" readOnly={draft.provider === 'Fal.ai' || draft.provider === '火山方舟'}
            value={draft.endpoint} maxLength={2048} autoComplete="off" spellCheck={false}
            aria-invalid={endpointInvalid || undefined} aria-describedby={endpointInvalid ? 'plugin-endpoint-error' : undefined}
            onChange={e => editProfile({ endpoint: e.target.value })} /></div>
          {issueMessage('plugin-endpoint')}
        </div>
        <div className="col-span-full"><Label htmlFor="plugin-key">{t('api.key')}</Label>
          <div className="api-input-wrap"><KeyRoundIcon /><Input id="plugin-key" type={showKey ? 'text' : 'password'} required={!hasBoundKey}
            autoComplete="off" spellCheck={false} placeholder={hasBoundKey ? '••••••••••••' : undefined}
            aria-invalid={keyInvalid || undefined} aria-describedby={keyInvalid ? 'plugin-key-error plugin-key-hint' : 'plugin-key-hint'}
            value={apiKey} maxLength={8192} onChange={e => editKey(e.target.value)} />
            <ViewportTooltip label={t(showKey ? 'api.hideKey' : 'api.showKey')}>
              <Button type="button" size="icon-sm" variant="ghost" className="api-reveal" disabled={!apiKey} aria-pressed={showKey}
                aria-label={t(showKey ? 'api.hideKey' : 'api.showKey')} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOffIcon /> : <EyeIcon />}</Button>
            </ViewportTooltip>
          </div>
          {issueMessage('plugin-key')}
          <small id="plugin-key-hint">{t(hasBoundKey ? 'api.savedKeyHint' : 'api.keyCleared')}</small>
        </div>
      </div>
      <div className="mt-5 border-t pt-5">
        <GenerationModelFields key={draft.id + ':' + draft.provider} profile={draft} apiKey={apiKey}
          catalogButton={catalogButton} controls={controls} onChange={updateModels} />
        {issueMessage()}
      </div>
    </form>
  </ApiConfigPanel>;
}
