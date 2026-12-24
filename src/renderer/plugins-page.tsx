import { publicServices, settingsKey } from './public-services';
import { useEffect, useRef, useState } from 'react';
import { Button } from './components/ui/button';
import { WorkspacePageHeader } from './workspace-page-header';
import { SidebarInset } from './components/ui/sidebar';
import { readPreference } from './lib/preferences';
import { useLanguage } from './language';
import { MediaApiEditor } from './media-api-editor';
import { mediaDefault, type MediaConfiguration } from '../shared/media-generation';
import { PluginEditor } from './plugin-editor';
import { legacyGenerationSettings } from './plugin-settings';
import { enabledGenerationIds, isConfigurableGenerationProfile } from '../shared/generation-profiles';
import { ApiSettingsDialog, type EditorStatus } from './api-config-dialog';
import type { ServiceId } from './plugin-settings';
import { ApiServiceIcon } from './api-service-icon';

export default function ApiPage() {
  const { t } = useLanguage();
  const [generation, setGeneration] = useState(() => legacyGenerationSettings(readPreference(settingsKey)));
  const [profileState, setProfileState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [media, setMedia] = useState<MediaConfiguration | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setProfileState('loading');
    window.studio.generationProfiles()
      .catch(() => window.studio.initializeGenerationProfiles(legacyGenerationSettings(localStorage.getItem(settingsKey))))
      .then(profiles => {
        if (live) { setGeneration(profiles); setProfileState('ready'); }
      }).catch(() => { if (live) setProfileState('failed'); });
    return () => { live = false; };
  }, [attempt]);
  useEffect(() => {
    let live = true;
    window.studio.mediaSettings().then(configuration => { if (live) setMedia(configuration); })
      .catch(() => { if (live) setMedia(null); });
    return () => { live = false; };
  }, [attempt]);
  const [selected, setSelected] = useState<typeof publicServices[number]>(publicServices[0]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorStatus, setEditorStatus] = useState<EditorStatus>({ dirty: false, saving: false });
  const editButton = useRef<HTMLButtonElement>(null);

  const enabled = new Set(enabledGenerationIds(generation));
  const settingsReady = profileState === 'ready';
  const enabledCount = generation.profiles.filter(profile => isConfigurableGenerationProfile(profile) && enabled.has(profile.id)).length;

  function ready(id: ServiceId) {
    return id === 'generation' ? settingsReady : !!media;
  }
  function closeEditor() {
    setEditorOpen(false);
    setEditorStatus({ dirty: false, saving: false });
  }

  function summaryFor(id: 'generation' | 'image' | 'video') {
    function describe(provider: string, model: string) {
      const source = provider === '火山方舟' ? t('api.volcanoArk') : provider;
      return t('api.defaultSummary', { source, model });
    }
    if (id === 'generation') {
      if (!settingsReady || !generation.defaultId || !enabled.has(generation.defaultId)) return;
      const profile = generation.profiles.find(p => p.id === generation.defaultId);
      if (profile?.model && isConfigurableGenerationProfile(profile) && !profile.disabledModels?.includes(profile.model)) {
        return describe(profile.provider, profile.model);
      }
      return;
    }
    if (media) {
      const target = mediaDefault(media, id);
      if (target) return describe(target.provider, target.model);
    }
  }

  const services = <>
    {(profileState === 'failed' || media === null) && <div role="alert" className="mb-3 flex items-center gap-2">
      {t('api.settingsLoadFailed')}<Button type="button" variant="outline" onClick={() => setAttempt(n => n + 1)}>{t('common.retry')}</Button>
    </div>}
    <ul className="grid grid-cols-1 items-start gap-3 @min-[56rem]:grid-cols-2">
      {publicServices.map(capability => {
        const { id, name, summary, description } = capability;
        const customCount = media?.profiles.filter(profile => profile.kind === id && profile.enabled).length ?? 0;
        const count = id === 'generation' ? enabledCount : customCount;
        const selectedModel = summaryFor(id);
        const configured = id === 'generation' ? generation.profiles.some(p => p.hasKey)
          : media?.profiles.some(p => p.kind === id && p.hasKey);
        const status = count ? 'api.enabledCount' : configured ? 'api.skillsDisabled' : 'api.unconfigured';
        const disabled = !ready(id);
        const statusLabel = t(status, { count });
        return <li key={id} className="relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[1.25rem_1.5rem] items-center gap-x-3 gap-y-1 rounded-2xl border bg-card p-4 transition-colors has-[:enabled:hover]:border-ring">
          <Button variant="link" aria-haspopup="dialog" aria-label={t('api.editNamed', { name: t(name) })}
            aria-description={[statusLabel, selectedModel, t(description)].filter(Boolean).join(' · ')} disabled={disabled}
            className="workspace-card-action absolute inset-0 z-0 h-full w-full cursor-pointer rounded-2xl p-0"
            onClick={event => {
              editButton.current = event.currentTarget;
              setSelected(capability);
              setEditorOpen(true);
            }} />
          <ApiServiceIcon service={id} inCard />
          <h2 className="pointer-events-none flex min-w-0 items-center gap-2 text-[15px] leading-5 font-semibold">
            <span className="min-w-0 truncate">{t(name)}</span>
            <span aria-hidden="true" className="workspace-card-hint">{t('api.clickToEdit')}</span>
          </h2>
          <p className="pointer-events-none col-start-2 row-start-2 truncate text-[13px] leading-[18px] text-muted-foreground">
            {selectedModel ?? (count ? t('api.chooseDefault') : t(summary))}
          </p>
          <span className={'pointer-events-none col-start-3 row-span-2 row-start-1 rounded-md px-2 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap ' +
            (status === 'api.unconfigured' ? 'bg-amber-100 text-amber-800'
              : status === 'api.skillsDisabled' ? 'bg-muted text-muted-foreground' : 'bg-emerald-50 text-emerald-800')}>
            {statusLabel}
          </span>
        </li>;
      })}
    </ul>
  </>;

  return <>
    <SidebarInset className="workspace-page workspace-list-page @container block">
      <WorkspacePageHeader title={t('navigation.api')} description={t('api.skillProvidersHint')} />
      {services}
    </SidebarInset>
    {editorOpen && <ApiSettingsDialog service={selected.id} ready={ready} status={editorStatus} finalFocus={editButton}
      onSwitch={id => {
        const next = publicServices.find(item => item.id === id);
        if (next) setSelected(next);
      }} onClose={closeEditor}>
      {selected.id === 'generation'
        ? <PluginEditor capability={selected} settings={generation} onStatusChange={setEditorStatus}
          onClose={closeEditor} onSave={async batch => {
            setGeneration(await window.studio.saveGenerationProfiles(batch));
            return true;
          }} />
        : media && <MediaApiEditor key={selected.id} kind={selected.id} configuration={media}
          onStatusChange={setEditorStatus} onClose={closeEditor} onSaved={setMedia} />}
    </ApiSettingsDialog>}
  </>;
}
