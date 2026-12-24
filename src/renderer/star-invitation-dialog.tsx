import { useEffect, useState } from 'react';
import { ArrowUpRight, StarIcon } from 'lucide-react';
import { Button } from './components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogIconClose, DialogTitle } from './components/ui/dialog';
import { useLanguage } from './language';
import { dismissInvitation, scheduleInvitation } from './star-invitation';
import './star-invitation.css';

// Decorative illustration of GitHub's split button. No repository data or actions.
function GitHubStarDemo() {
  const { t } = useLanguage();
  return <svg aria-hidden="true" className="star-demo pointer-events-none mx-auto h-20 w-full overflow-visible select-none"
    viewBox="0 10 200 58" fill="none">
    <g transform="translate(46.5 25)">
      <g className="star-demo-button">
        <rect className="star-demo-frame" x=".5" y=".5" width="106" height="27" rx="5.5" stroke="#d1d9e0" />
        <g className="star-demo-icon">
          <StarIcon x="8" y="6" width="16" height="16" strokeWidth="2" />
        </g>
        <g fill="#25292e">
          <text className="star-demo-before" x="29" y="18">{t('start.githubStar')}</text>
          <text className="star-demo-after" x="29" y="18">{t('start.githubStarred')}</text>
        </g>
        <g className="star-demo-end">
          <path d="M80.5 1v26" stroke="#d1d9e0" />
          <path d="M90 12.5h8l-4 4z" fill="#59636e" />
        </g>
      </g>
    </g>
    <g transform="translate(143 22)">
      <text className="star-demo-plus" textAnchor="middle">+1</text>
    </g>
    <g transform="translate(99 43)">
      <g className="star-demo-pointer" strokeLinejoin="round" strokeLinecap="round">
        <path className="star-demo-arrow" d="M0 0v17l4.2-4.2 3.2 7.3 3.4-1.5-3.3-7.1h6.1z"
          fill="#16191d" stroke="white" strokeWidth="1.25" />
        <path className="star-demo-hand" d="M0 11V1.6a1.6 1.6 0 0 1 3.2 0v6a1.65 1.65 0 0 1 3.3 0v1a1.6 1.6 0 0 1 3.2 0v1a1.55 1.55 0 0 1 3.1 0v4c0 3-1.8 4.6-1.8 6.4H1.8c0-2-2-3.5-3.4-5.4l-3.2-4.4c-1.2-1.8.9-3.6 2.5-2.1Z"
          fill="white" stroke="#16191d" strokeWidth="1.2" />
      </g>
    </g>
  </svg>;
}

export function StarInvitationDialog({ onVisit, onDismiss }: {
  onVisit(): Promise<void>;
  onDismiss(): void;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => scheduleInvitation(() => setOpen(true)), []);

  async function visit() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onVisit();
      setOpen(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={next => {
    if (!next && open) {
      dismissInvitation();
      onDismiss();
      setOpen(false);
    }
  }}>
    <DialogContent showCloseButton={false}
      className="max-h-[calc(100dvh-2rem)] w-[22rem] gap-5 overflow-y-auto pb-4 text-center sm:max-w-sm">
      <DialogIconClose />
      <div className="grid min-w-0 justify-items-center gap-2">
        <GitHubStarDemo />
        <DialogTitle className="text-xl leading-7 font-semibold tracking-tight text-balance [&:lang(zh-CN)]:ps-2">
          {t('start.starTitle')}
        </DialogTitle>
        <DialogDescription className="max-w-64 leading-relaxed text-balance whitespace-pre-line">
          {t('start.starDescription')}
        </DialogDescription>
      </div>
      <div className="mx-auto grid w-full max-w-72 gap-1">
        {failed && <p role="alert" className="text-sm text-destructive">{t('settings.gitHubOpenFailed')}</p>}
        <Button size="lg" className="cursor-pointer" disabled={busy} onClick={visit}>
          {t('start.starVisit')}<ArrowUpRight aria-hidden="true" />
        </Button>
        <DialogClose render={<Button variant="ghost" className="cursor-pointer text-muted-foreground" />}>
          {t('start.starLater')}
        </DialogClose>
      </div>
    </DialogContent>
  </Dialog>;
}
