import { ViewportTooltip } from './viewport-controls/viewport-tooltip';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDownIcon, XIcon } from 'lucide-react';
import type { ConfigurableGenerationProvider } from '../shared/generation-profiles';
import { TabsRoot, TabsList, TabsPanel, TabsTrigger } from './components/ui/tabs';
import { Select } from './components/ui/select';
import { Button } from './components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './components/ui/dialog';
import { useLanguage } from './language';
import type { Message } from './i18n/locale';
import type { ServiceId } from './plugin-settings';
import { publicServices } from './public-services';
import { ApiServiceIcon } from './api-service-icon';
import './api-config-dialog.css';

export type ApiSource = ConfigurableGenerationProvider;

export interface DefaultModel<S extends string> {
  source: S;
  model: string;
  displayName?: string;
  profileId?: string;
  profileName?: string;
}

function optionKey(item: DefaultModel<string>) {
  return JSON.stringify([item.source, item.profileId, item.model]);
}

export interface EditorStatus { dirty: boolean; saving: boolean }

function ApiServiceTabs({ service, ready, saving, onSwitch }: {
  service: ServiceId;
  ready: (id: ServiceId) => boolean;
  saving: boolean;
  onSwitch: (id: ServiceId) => void;
}) {
  const { t } = useLanguage();
  const area = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const container = area.current;
    const viewport = strip.current;
    const list = viewport?.firstElementChild;
    if (!container || !viewport || !list) return;
    const update = () => {
      // Compare against the full space, including any room taken by the overflow menu.
      setOverflow(list.scrollWidth > container.clientWidth);
      viewport.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(viewport);
    observer.observe(list);
    return () => observer.disconnect();
  }, [service]);

  return <div ref={area} className="flex min-w-0 flex-1 items-center gap-1">
    <div ref={strip} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]" onWheel={event => {
      if (!event.deltaX && !event.shiftKey && !event.ctrlKey) event.currentTarget.scrollLeft += event.deltaY;
    }}>
      <TabsList aria-label={t('navigation.api')} className="w-max gap-1 border-0">
        {publicServices.map(item => <TabsTrigger key={item.id} value={item.id} disabled={saving || !ready(item.id)}
          className="api-service-tab flex h-12 shrink-0 cursor-pointer items-center gap-2 px-3 text-sm whitespace-nowrap -outline-offset-2 hover:text-foreground disabled:cursor-default disabled:opacity-50">
          <ApiServiceIcon service={item.id} />
          {t(item.tabName)}
        </TabsTrigger>)}
      </TabsList>
    </div>
    {overflow && <Select<ServiceId> label={t('api.allApis')} showTooltip value={service} disabled={saving} onChange={onSwitch}
      items={publicServices.map(item => ({ value: item.id, label: t(item.tabName), disabled: !ready(item.id) }))}
      trigger={<Button type="button" variant="ghost" size="icon-sm"><ChevronDownIcon aria-hidden="true" /></Button>} />}
  </div>;
}

export function ApiSettingsDialog({ service, ready, status, finalFocus, onSwitch, onClose, children }: {
  service: ServiceId;
  ready: (id: ServiceId) => boolean;
  status: EditorStatus;
  finalFocus: RefObject<HTMLButtonElement | null>;
  onSwitch: (id: ServiceId) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const [pending, setPending] = useState<ServiceId>();
  function switchTab(value: unknown) {
    const next = publicServices.find(item => item.id === value);
    if (!next || next.id === service || !ready(next.id) || status.saving) return;
    if (status.dirty) setPending(next.id);
    else onSwitch(next.id);
  }
  return <Dialog open onOpenChange={open => { if (!open && !status.saving) onClose(); }}>
    <DialogContent className="api-config-dialog" showCloseButton={false} finalFocus={finalFocus}>
      <DialogTitle className="sr-only">{t('navigation.api')}</DialogTitle>
      <TabsRoot value={service} onValueChange={switchTab} className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b px-3">
          <ApiServiceTabs service={service} ready={ready} saving={status.saving} onSwitch={switchTab} />
          <ViewportTooltip label={t('common.close')}>
            <DialogClose disabled={status.saving} aria-label={t('common.close')}
              render={<Button variant="ghost" size="icon-lg" />}><XIcon /></DialogClose>
          </ViewportTooltip>
        </header>
        <TabsPanel key={service} value={service} className="flex min-h-0 flex-1 flex-col">
          {children}
        </TabsPanel>
      </TabsRoot>
      {pending && <Dialog open onOpenChange={open => { if (!open) setPending(undefined); }}>
        <DialogContent showCloseButton={false} className="gap-4 rounded-2xl">
          <DialogTitle>{t('api.unsavedTitle')}</DialogTitle>
          <DialogDescription>{t('api.unsavedSwitch')}</DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setPending(undefined)}>{t('api.keepEditing')}</Button>
            <Button variant="destructive" onClick={() => { setPending(undefined); onSwitch(pending); }}>
              {t('api.discardAndSwitch')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}

interface ApiConfigPanelProps<S extends string> {
  service: ServiceId;
  providers: readonly S[];
  enabledSources: ReadonlySet<S>;
  source: S;
  onSourceChange: (source: S) => void;
  onClose: () => void;
  saving: boolean;
  formId: string;
  selection?: DefaultModel<S>;
  defaultModels: DefaultModel<S>[];
  onChooseDefault: (item: DefaultModel<S>) => void;
  error: Message | null;
  access: ReactNode;
  children: ReactNode;
}

export function ApiConfigPanel<S extends string>({ service, providers, enabledSources, source, onSourceChange,
  onClose, saving, formId, selection, defaultModels, onChooseDefault, error, access, children }: ApiConfigPanelProps<S>) {
  const { t } = useLanguage();
  const summary = publicServices.find(item => item.id === service)?.summary;
  function sourceLabel(value: S) {
    if (value === '火山方舟') return t('api.volcanoArk');
    return value;
  }
  const missingDefault = enabledSources.size > 0 && !selection;
  const options = defaultModels.map((item, index) => {
    const previous = defaultModels[index - 1];
    const provider = sourceLabel(item.source);
    const profile = item.profileName && item.profileName !== item.source ? ' / ' + item.profileName : '';
    return {
      value: optionKey(item),
      label: provider + profile + ' · ' + (item.displayName || item.model),
      separatorBefore: index > 0 && (previous.source !== item.source || previous.profileId !== item.profileId)
    };
  });
  function sourceButton(value: S) {
    return <Button key={value} type="button" variant="ghost" className="api-source" aria-current={source === value}
      onClick={() => onSourceChange(value)}>
      <span>{sourceLabel(value)}</span>
      {enabledSources.has(value) && <span className="api-source-badge" data-default={selection?.source === value}>
        {t(selection?.source === value ? 'api.default' : 'api.skillsEnabled')}
      </span>}
    </Button>;
  }
  return <>
    <div className="api-config-summary grid min-h-14 shrink-0 items-center gap-x-3 gap-y-2 border-b px-4 py-2 sm:px-[27px]">
      {summary && <DialogDescription className="text-[13px] leading-[18px]">{t(summary)}</DialogDescription>}
      <span className="whitespace-nowrap text-sm font-medium text-foreground">{t('api.defaultMediaModel')}</span>
      <Select label={t('api.defaultMediaModel')} variant="field" className="api-select h-9"
        items={options} value={selection ? optionKey(selection) : null} disabled={saving || !options.length}
        placeholder={t(!enabledSources.size ? 'api.noEnabled' : 'api.chooseDefault')}
        onChange={key => {
          const item = defaultModels.find(option => optionKey(option) === key);
          if (item) onChooseDefault(item);
        }} />
    </div>
    <div className="api-config-body" inert={saving}>
      <aside className="api-sidebar">
        <nav aria-label={t('api.provider')}>
          {providers.length > 0 && <>
            <h3>{t('api.customApiGroup')}</h3>
            {providers.map(sourceButton)}
          </>}
        </nav>
      </aside>
      <div className="api-config-main" data-needs-default={missingDefault} key={source}>
        <div className="api-profile-header">
          <div>
            <h3 className="api-source-title">{sourceLabel(source)}</h3>
            <p className="mt-1 text-[13px] text-muted-foreground">{t('api.billingHint')}</p>
          </div>
          {access}
        </div>
        {children}
      </div>
    </div>
    <footer className="api-config-footer">
      {error && <p role="alert" className="api-footer-message text-destructive">{t(error)}</p>}
      <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
      <Button type="submit" form={formId} variant="default" disabled={saving || missingDefault} className="px-5">{t('settings.save')}</Button>
    </footer>
  </>;
}
