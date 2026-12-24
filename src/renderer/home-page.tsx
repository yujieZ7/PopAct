import { useEffect, useState } from 'react';
import { ChevronRight, PlugIcon, StarIcon } from 'lucide-react';
import type { ProjectSummary } from '../shared/project';
import { Button } from './components/ui/button';
import { SidebarInset } from './components/ui/sidebar';
import { WindowToast } from './components/ui/toast';
import { useLanguage } from './language';
import type { Message } from './i18n/locale';
import { readPreference, savePreference } from './lib/preferences';
import { useHomeAgents } from './home-agents';
import { AgentConnectionsPage } from './agent-connections-page';
import { RecentProjectCards } from './project-list';
import { StarInvitationDialog } from './star-invitation-dialog';
import { invitationFinished, visitGitHub } from './star-invitation';

const entryKey = 'studio.home.agentsReviewed';
const quickStartGuideBase = 'https://github.com/manycore-research/PopAct/blob/master/docs/quick-start/';

interface Props {
  ready: boolean;
  recent: ProjectSummary[];
  onOpen(project: ProjectSummary): void;
  onDelete(id: string): Promise<void>;
  onNavigate(page: 'projects'): void;
}

export function HomePage({ ready, recent, onOpen, onDelete, onNavigate }: Props) {
  const { language, t } = useLanguage();
  const guideFile = language === 'zh-CN' ? 'README.md' : 'README.en.md';
  const quickStartPrompt = t('home.quickStartPrompt', { url: quickStartGuideBase + guideFile });
  const agents = useHomeAgents();
  const [showAgents, setShowAgents] = useState(false);
  const [first, setFirst] = useState(() => !readPreference(entryKey));
  const [quiet, setQuiet] = useState(invitationFinished);
  const [notice, setNotice] = useState<{ message: Message } | null>(null);
  useEffect(() => {
    void window.studio.reportHomeVisible(true);
    return () => { void window.studio.reportHomeVisible(false); };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function manage() {
    setShowAgents(true);
  }

  async function visit() {
    await visitGitHub();
    setQuiet(true);
  }

  async function openGitHub() {
    try {
      await visit();
    } catch {
      setNotice({ message: 'settings.gitHubOpenFailed' });
    }
  }

  async function copyQuickStart() {
    try {
      await navigator.clipboard.writeText(quickStartPrompt);
      setNotice({ message: 'home.quickStartCopied' });
    } catch {
      setNotice({ message: 'home.copyFailed' });
    }
  }

  function enter() {
    savePreference(entryKey, '1');
    setFirst(false);
    setShowAgents(false);
  }

  if (first || showAgents) {
    return <AgentConnectionsPage agents={agents} first={first} onBack={enter} />;
  }

  return <SidebarInset className="workspace-page home-page block">
    <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={manage}>
          <PlugIcon />{t('start.agents')}
          <span className="text-xs text-muted-foreground" role="status">{agents.summary}</span><ChevronRight />
        </Button>
        <Button variant="outline" className="home-github ml-auto" data-quiet={quiet || undefined} onClick={openGitHub}>
          <StarIcon aria-hidden="true" />{t('settings.openGitHub')}
        </Button>
      </div>
      <header className="home-intro relative isolate py-4 text-center">
        <h1 className="font-heading text-2xl font-semibold tracking-tight lg:text-3xl">{t('start.title')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('start.subtitle')}</p>
      </header>
      <section className="rounded-2xl border p-5">
        <h2 className="font-heading text-lg font-semibold">{t('home.quickStart')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('home.quickStartHint')}</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 rounded-xl border bg-muted p-3 text-sm leading-relaxed wrap-anywhere select-text">
            {quickStartPrompt}
          </p>
          <Button variant="outline" className="shrink-0" onClick={copyQuickStart}>{t('home.quickStartCopy')}</Button>
        </div>
      </section>
      <RecentProjectCards recent={recent} onOpen={onOpen} onDelete={onDelete}
        onAll={() => onNavigate('projects')} />
      {ready && !quiet && <StarInvitationDialog onVisit={visit} onDismiss={() => setQuiet(invitationFinished())} />}
    </div>
    {notice && <WindowToast onClose={() => setNotice(null)}>{t(notice.message)}</WindowToast>}
  </SidebarInset>;
}
