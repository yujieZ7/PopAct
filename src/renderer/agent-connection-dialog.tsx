import { useEffect, useState, type ReactElement } from 'react';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from './components/ui/dialog';
import { agentConnectionPrompt, projectConnectionText, type McpConnectionSettings } from './agent-connection-prompt';
import { WindowToast } from './components/ui/toast';
import { useLanguage } from './language';

export function AgentConnectionDialog({ trigger, onCopied, projectId }: {
  trigger: ReactElement;
  onCopied?: () => void;
  projectId?: string;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [connection, setConnection] = useState<McpConnectionSettings | null>();
  const prompt = connection ? agentConnectionPrompt(t, connection, projectId) : '';
  const hint = projectId ? projectConnectionText(t, 'agent.projectConnectionHint') : t('home.connectAgentHint');

  useEffect(() => {
    if (!open) return;
    let active = true;
    window.studio.getMcpConnection().then(settings => {
      if (active) setConnection(settings);
    }).catch(() => {
      if (active) setConnection(null);
    });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  async function copyPrompt() {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      setCopyError(true);
      return;
    }
    setOpen(false);
    if (onCopied) onCopied();
    else setCopied(true);
  }

  return <>
    <Dialog open={open} onOpenChange={next => {
      setOpen(next);
      setCopyError(false);
      if (next) {
        setCopied(false);
        setConnection(undefined);
      }
    }}>
      <DialogTrigger render={trigger} />
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-xl">
        <div className="grid gap-2 pr-8">
          <DialogTitle>{t('home.connectAgent')}</DialogTitle>
          <DialogDescription>{hint}</DialogDescription>
        </div>
        {prompt && (
          <pre
            tabIndex={0}
            className="min-h-0 overflow-y-auto overscroll-contain rounded-xl bg-muted p-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere select-text [scrollbar-color:var(--ring)_transparent] [scrollbar-width:thin]"
          >{prompt}</pre>
        )}
        {connection === null && <p role="alert" className="text-destructive">{t('home.connectionConfigFailed')}</p>}
        {copyError && <p role="alert" className="text-destructive">{t('home.copyPromptFailed')}</p>}
        <DialogFooter>
          <Button disabled={!prompt} onClick={() => void copyPrompt()}>{t('home.copyPrompt')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {copied && <WindowToast onClose={() => setCopied(false)}>{t('home.promptCopied')}</WindowToast>}
  </>;
}
