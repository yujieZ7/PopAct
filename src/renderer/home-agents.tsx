import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, PlugIcon } from 'lucide-react';
import { agentStatus, homeAgents, type HomeAgent, type HomeAgentSetup } from '../shared/home-agents';
import type { CodexLaunch } from '../shared/codex-launch';
import { AgentConnectionDialog } from './agent-connection-dialog';
import { codexLaunchMessage } from './codex-launch-message';
import { Button } from './components/ui/button';
import { Spinner } from './components/ui/spinner';
import { useLanguage } from './language';
import { useAgentConnections } from './use-agent-connections';

export function useHomeAgents() {
  const live = useAgentConnections();
  const [setup, setSetup] = useState<HomeAgentSetup>();
  const [launch, setLaunch] = useState<CodexLaunch>({ phase: 'idle' });
  const [opening, setOpening] = useState<HomeAgent>();
  const [failure, setFailure] = useState<{ agent: HomeAgent; config: boolean }>();
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    const status = await window.studio.getHomeAgentSetup().catch(() => undefined);
    if (id === revision.current) {
      setSetup(status ?? { Codex: 'unknown', 'Claude Code': 'unknown', WorkBuddy: 'unknown' });
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      revision.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  useEffect(() => {
    let active = true;
    let timer: number;
    async function read() {
      const state = await window.studio.getCodexLaunch().catch(() => undefined);
      if (!active || !state) return;
      setLaunch(state);
      if (state.phase === 'opening' || state.phase === 'waiting') timer = window.setTimeout(read, 1000);
    }
    if (!opening) void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [opening]);

  async function connect(agent: HomeAgent) {
    if (opening) return;
    setOpening(agent);
    setFailure(undefined);
    try {
      if (agent === 'Codex') {
        setLaunch(await window.studio.startCodexChat(launch.phase === 'conflict', undefined, true));
      } else {
        const result = agent === 'WorkBuddy'
          ? await window.studio.openWorkBuddyAuthorization()
          : await window.studio.openDesktopAgent(agent, 'home', { prompt: verify });
        if (result === 'configFailed') setFailure({ agent, config: true });
      }
    } catch {
      setFailure({ agent, config: false });
    } finally {
      setOpening(undefined);
      void refresh();
    }
  }

  const { t } = useLanguage();
  const verify = t('start.check');
  const rows = homeAgents.map(name => {
    const session = live?.find(item => item.name === name);
    const detected = agentStatus(name, setup?.[name], session);
    // A failed launch can leave a valid registration on disk. Keep retry available.
    const failed = failure?.agent === name || (name === 'Codex' && launch.phase === 'error');
    const status = opening === name ? 'connecting'
      : failed && detected === 'configured' ? 'unknown' : detected;
    const ready = status === 'online' || status === 'configured';
    const labels = {
      online: 'start.ready', configured: 'start.ready', checking: 'start.checking', connecting: 'start.connecting',
      missing: 'start.missing', unknown: 'start.unknown', unavailable: 'start.unavailable', authorize: 'start.pending'
    } as const;
    const label = t(labels[status]);
    return { name, status, ready, label };
  });
  const available = rows.filter(row => row.ready).length;
  const busy = rows.some(row => row.status === 'connecting');
  const summary = available ? t('start.available', { count: available })
    : busy ? t('start.connecting') : !setup ? t('start.checking') : t('start.offline');
  return { rows, summary, launch, opening, failure, connect };
}

export type HomeAgents = ReturnType<typeof useHomeAgents>;

export function AgentMark({ name }: { name: string }) {
  return <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-sm font-semibold" aria-hidden="true">
    {name === 'Codex' ? '⌘' : name === 'Claude Code' ? '✳' : name[0]}
  </span>;
}

export function HomeConnections({ agents, first, onHome, onCopied }: {
  agents: HomeAgents; first: boolean; onHome(): void; onCopied(): void;
}) {
  const { t } = useLanguage();
  return <section className="mx-auto grid max-w-xl gap-5 py-6">
    <div>
      <h1 className="font-heading text-2xl font-bold tracking-tight">{t('start.agents')}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t('start.intro')}</p>
    </div>
    <div className="grid gap-3">
      {agents.rows.map(({ name, status, ready, label }) => {
        const failed = !ready && agents.failure?.agent === name ? agents.failure : undefined;
        const pending = status === 'connecting' || status === 'checking';
        const conflict = name === 'Codex' && agents.launch.phase === 'conflict';
        const message = failed ? t(failed.config ? 'home.agentConfigFailed' : 'home.agentOpenFailed', {
          agent: name, file: name === 'WorkBuddy' ? 'mcp.json' : '.claude.json'
        }) : name === 'Codex' && !ready ? codexLaunchMessage(agents.launch, t) : '';
        return <div key={name} className="rounded-2xl border bg-card p-4">
          <div className="flex flex-wrap items-center gap-3">
            <AgentMark name={name} />
            <span className="flex-1 font-semibold whitespace-nowrap">{name}</span>
            <span role="status" className={'flex items-center gap-2 text-sm ' + (ready ? 'text-emerald-600' : 'text-muted-foreground')}>
              {pending && <Spinner />}{label}
            </span>
            {ready ? <span className="text-xs text-muted-foreground">
              {t(status === 'online' ? 'start.online' : 'start.registered')}
            </span> : !pending && <Button size="sm" variant="outline" disabled={!!agents.opening}
              onClick={() => void agents.connect(name)}>
              {t(conflict ? 'home.codexSwitch' : name === 'WorkBuddy' ? 'start.authorize' : failed ? 'common.retry' : 'start.connect')}
            </Button>}
          </div>
          {message && <p role="status" className="mt-2 text-sm whitespace-pre-line wrap-anywhere text-muted-foreground">{message}</p>}
          {name === 'WorkBuddy' && status === 'authorize' && <p className="mt-2 text-sm text-muted-foreground">{t('home.workBuddyTrustHint')}</p>}
        </div>;
      })}
      <AgentConnectionDialog onCopied={onCopied} trigger={
        <Button variant="outline" className="h-auto justify-start rounded-2xl p-4">
          <PlugIcon />{t('start.other')}<ChevronRight className="ml-auto" />
        </Button>
      } />
    </div>
    {first && <Button size="lg" onClick={onHome}>{t('start.enter')}</Button>}
  </section>;
}
