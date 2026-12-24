import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button } from './components/ui/button';
import { SidebarInset } from './components/ui/sidebar';
import { WindowToast } from './components/ui/toast';
import { HomeConnections, type HomeAgents } from './home-agents';
import { useLanguage } from './language';

interface Props {
  agents: HomeAgents;
  first?: boolean;
  onBack(): void;
}

export function AgentConnectionsPage({ agents, first = false, onBack }: Props) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 2800);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  return <SidebarInset className="workspace-page home-page block">
    {!first && <Button variant="ghost" size="sm" onClick={onBack}>
      <ChevronLeft />{t('start.back')}
    </Button>}
    <HomeConnections agents={agents} first={first} onHome={onBack} onCopied={() => setCopied(true)} />
    {copied && <WindowToast onClose={() => setCopied(false)}>{t('home.promptCopied')}</WindowToast>}
  </SidebarInset>;
}
