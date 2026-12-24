import { useCallback, useEffect, useRef, useState } from 'react';
import { PlusIcon } from 'lucide-react';
import type { InstalledSkill, SkillCopy, SkillDocument, SkillImport } from '../shared/skills';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './components/ui/dialog';
import { SidebarInset } from './components/ui/sidebar';
import { WorkspacePageHeader, WorkspaceTabs } from './workspace-page-header';
import { WindowToast } from './components/ui/toast';
import { Empty } from './components/ui/empty';
import { TabsRoot, TabsPanel } from './components/ui/tabs';
import { useLanguage } from './language';
import { copySkillPrompts } from './skill-prompt';
import { SkillDetails } from './skill-details';

type SkillDialog =
  | { type: 'import'; skill: SkillImport }
  | { type: 'details'; skill: SkillDocument; copy: SkillCopy }
  | { type: 'remove'; skill: SkillDocument; copy: 'imported' };

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error);
}

export default function SkillsPage() {
  const { t } = useLanguage();
  const [tab, setTab] = useState('bundled');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState<{ success: boolean }>();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyPrompt(skill: string | SkillDocument, copy?: SkillCopy) {
    try {
      await copySkillPrompts([skill], t, copy);
      setCopied({ success: true });
    } catch {
      setCopied({ success: false });
    }
  }

  const [skills, setSkills] = useState<InstalledSkill[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<SkillDialog | null>(null);
  const pendingToggles = useRef(new Set<string>());
  const [savingSkills, setSavingSkills] = useState<ReadonlySet<string>>(() => new Set());
  const listRequests = useRef({ started: 0, applied: 0 });

  const reload = useCallback(async () => {
    const requests = listRequests.current;
    const request = ++requests.started;
    const items = await window.studio.listSkills();
    if (request > requests.applied) {
      requests.applied = request;
      setSkills(items);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void reload()
      .catch(err => { if (active) setError(errorMessage(err)); })
      .finally(() => { if (active) setBusy(false); });
    const unsubscribe = window.studio.onSkillsChanged(() => {
      void reload()
        .catch(err => { if (active) setError(errorMessage(err)); });
    });
    return () => {
      active = false;
      const requests = listRequests.current;
      requests.applied = requests.started;
      unsubscribe();
    };
  }, [reload]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  async function toggleSkill(name: string, enabled: boolean, copy: SkillCopy) {
    const key = copy + ':' + name;
    const pending = pendingToggles.current;
    if (busy || pending.has(key)) return;
    pending.add(key);
    setSavingSkills(new Set(pending));
    setError('');
    try {
      await window.studio.setSkillEnabled(name, enabled, copy);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      pending.delete(key);
      setSavingSkills(new Set(pending));
    }
  }

  function dismissDialog() {
    setDialog(dialog?.type === 'remove' ? { ...dialog, type: 'details' } : null);
  }

  async function confirm() {
    if (dialog?.type === 'import') {
      await window.studio.installSkill(dialog.skill.token);
      setQuery('');
      setTab('local');
    } else if (dialog?.type === 'remove' && selected && !selected.bundled) {
      await window.studio.removeSkill(selected.name);
    }
    await reload();
  }

  const dialogTitle = dialog?.type === 'import' ? (dialog.skill.update ? 'skills.update' : 'skills.import') : 'skills.removeSkill';

  const importedNames = new Set(skills.filter(skill => !skill.bundled).map(skill => skill.name));
  const selected = dialog && dialog.type !== 'import' ? skills.find(skill =>
    skill.name === dialog.skill.name && Boolean(skill.bundled) === (dialog.copy === 'bundled')) : undefined;
  const copyFeedback = copied && t(copied.success ? 'start.copied' : 'home.copyFailed');

  function isSaving(skill: InstalledSkill) {
    return savingSkills.has((skill.bundled ? 'bundled:' : 'imported:') + skill.name);
  }

  function isOverridden(skill: InstalledSkill) {
    return Boolean(skill.bundled) && importedNames.has(skill.name);
  }

  function canCopy(skill: InstalledSkill) {
    return skill.enabled && !busy && !isSaving(skill) && !isOverridden(skill);
  }

  const term = query.trim().toLocaleLowerCase();
  const matches = term ? skills.filter(skill =>
    [skill.name, skill.description].some(value => value?.toLocaleLowerCase().includes(term))) : skills;

  function renderGroup(copy: SkillCopy) {
    const bundled = copy === 'bundled';
    const items = matches.filter(skill => Boolean(skill.bundled) === bundled);
    if (term && !items.length) return null;
    return <section aria-label={t(bundled ? 'skills.builtInSkills' : 'skills.mySkills')} aria-busy={busy} className="@container">
      {term && <h2 className="mb-3 text-sm font-semibold">{t(bundled ? 'start.builtin' : 'start.mine')}</h2>}
      {!busy && !error && !items.length && <Empty title={t(bundled ? 'skills.emptyBuiltin' : 'skills.emptyLocal')}>
        {!bundled && <p className="text-sm text-muted-foreground">
          {t('skills.emptyLocalHint', { action: t('skills.addLocal') })}
        </p>}
      </Empty>}
      <ul className="grid grid-cols-1 gap-3 @min-[600px]:grid-cols-2">{items.map(skill => {
        return <li key={skill.name} data-inactive={!skill.enabled || undefined}
          className="relative flex min-w-0 items-center gap-3 rounded-2xl border bg-card p-4 transition-colors hover:border-ring data-[inactive]:bg-muted/60 data-[inactive]:text-muted-foreground data-[inactive]:grayscale">
          <Button variant="link" aria-haspopup="dialog" aria-label={skill.name} disabled={busy}
            aria-description={skill.enabled ? undefined : t('skills.disabled')}
            className="workspace-card-action absolute inset-0 z-0 h-full w-full cursor-pointer rounded-2xl p-0"
            onClick={() => void run(async () => {
              setCopied(undefined);
              setDialog({ type: 'details', copy, skill: await window.studio.readSkill(skill.name, copy) });
            })} />
          <span className="pointer-events-none grid size-9 shrink-0 place-items-center rounded-xl border bg-muted text-xs font-semibold" aria-hidden="true">
            {Array.from(skill.name).slice(0, 2).join('')}
          </span>
          <div className="pointer-events-none min-w-0 flex-1">
            <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <span className="min-w-0 truncate">{skill.name}</span>
              <span aria-hidden="true" className="workspace-card-hint">{t('skills.clickForDetails')}</span>
            </h2>
            <p className="mt-1 min-h-5 truncate text-sm text-muted-foreground">{skill.description}</p>
            {isOverridden(skill) &&
              <p className="mt-1 text-xs text-muted-foreground">{t('skills.importTakesPriority')}</p>}
          </div>
          <Button size="sm" variant="secondary" className="relative z-10 cursor-pointer"
            aria-label={t('start.prompt') + ' ' + skill.name} disabled={!canCopy(skill)}
            onClick={() => void copyPrompt(skill.name, copy)}>{t('home.quickStartCopy')}</Button>
        </li>;
      })}</ul>
    </section>;
  }

  return <SidebarInset className="workspace-page workspace-list-page block">
    <TabsRoot value={tab} onValueChange={value => setTab(String(value))}>
      <WorkspacePageHeader title={t('skills.title')} description={t('start.skillHint')}
        search={{ label: t('start.search'), value: query, onChange: setQuery }}
        actions={<Button disabled={busy} onClick={() => void run(async () => {
          const skill = await window.studio.chooseSkill();
          if (skill) setDialog({ type: 'import', skill });
        })}><PlusIcon />{t('skills.addLocal')}</Button>}>
        {term ? <p role="status" className="flex h-10 items-center text-sm text-muted-foreground">
          {t('start.results', { count: matches.length })}
        </p> : <WorkspaceTabs label={t('skills.title')} options={[
          { value: 'bundled', label: t('start.builtin') },
          { value: 'local', label: t('start.mine') }
        ]} />}
      </WorkspacePageHeader>
      {copyFeedback && !dialog && <WindowToast onClose={() => setCopied(undefined)}>{copyFeedback}</WindowToast>}
      {error && <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border p-3">
        <p className="min-w-0 flex-1 break-words">{t('skills.operationFailed')} {error}</p>
        <Button variant="outline" disabled={busy} onClick={() => void run(reload)}>{t('skills.refresh')}</Button>
      </div>}
      {term ? <div className="grid min-w-0 gap-5">
        {!busy && !error && !matches.length && <Empty title={t('start.noMatch')} />}
        {renderGroup('bundled')}
        {renderGroup('imported')}
      </div> : <>
        <TabsPanel value="bundled">{renderGroup('bundled')}</TabsPanel>
        <TabsPanel value="local">{renderGroup('imported')}</TabsPanel>
      </>}
    </TabsRoot>
    {dialog && (dialog.type === 'import' || selected) && <Dialog open onOpenChange={open => { if (!open) dismissDialog(); }}>
      {dialog.type === 'details' && selected ? <SkillDetails
        skill={dialog.skill}
        enabled={selected.enabled}
        disabled={busy || isSaving(selected)}
        error={error}
        copyFeedback={copyFeedback}
        onEnabledChange={enabled => void toggleSkill(selected.name, enabled, dialog.copy)}
        onCopy={canCopy(selected) ? () => void copyPrompt(dialog.skill) : undefined}
        onRemove={selected.bundled ? undefined : () => setDialog({ type: 'remove', copy: 'imported', skill: dialog.skill })}
      /> : <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-xl">
        <DialogTitle className="pr-8">{t(dialogTitle)}</DialogTitle>
        <div className="grid gap-2">
          <h3 className="break-all font-semibold">{dialog.skill.name}</h3>
          <DialogDescription>{dialog.skill.description}</DialogDescription>
        </div>
        {dialog.type === 'remove' && <p>{t('skills.removeCopyHint')}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={dismissDialog}>{t('common.cancel')}</Button>
          <Button variant={dialog.type === 'remove' ? 'destructive' : 'default'} onClick={() => { void run(confirm); setDialog(null); }}>{t(dialogTitle)}</Button>
        </DialogFooter>
      </DialogContent>}
    </Dialog>}
  </SidebarInset>;
}
