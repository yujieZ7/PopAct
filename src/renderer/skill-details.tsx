import type { ComponentProps } from 'react';
import { CopyIcon, MessageSquareQuoteIcon, PuzzleIcon } from 'lucide-react';
import Markdown from 'markdown-to-jsx/react';
import type { SkillDocument } from '../shared/skills';
import { Button } from './components/ui/button';
import { Switch } from './components/ui/switch';
import { DialogContent, DialogDescription, DialogFooter, DialogIconClose, DialogTitle } from './components/ui/dialog';
import { useLanguage } from './language';
import { skillPrompt } from './skill-prompt';
import './skill-details.css';

// Imported skill documents are read-only. Keep references selectable without loading their targets.
const markdownOptions = {
  forceBlock: true,
  forceWrapper: true,
  disableParsingRawHTML: true,
  overrides: {
    a: ({ children, href }: ComponentProps<'a'>) => <span>{children}{href && children !== href && <> ({href})</>}</span>,
    img: ({ alt, src }: ComponentProps<'img'>) => <span>{alt}{src && <> ({src})</>}</span>,
  },
};

interface SkillDetailsProps {
  skill: SkillDocument;
  enabled: boolean;
  disabled: boolean;
  error: string;
  copyFeedback?: string;
  onEnabledChange: (enabled: boolean) => void;
  onCopy?: () => void;
  onRemove?: () => void;
}

export function SkillDetails({
  skill, enabled, disabled, error, copyFeedback, onEnabledChange, onCopy, onRemove
}: SkillDetailsProps) {
  const { t } = useLanguage();
  return <DialogContent showCloseButton={false} className="flex max-h-[min(85dvh,50rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[min(46rem,calc(100%-2rem))]">
    <header className="flex shrink-0 items-center gap-3 border-b p-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-muted/60">
        <PuzzleIcon aria-hidden="true" className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="mb-0.5 text-xs leading-4 font-medium text-muted-foreground">{t('skills.details')}</p>
        <DialogTitle className="text-lg leading-[22px] font-semibold tracking-tight wrap-anywhere">{skill.name}</DialogTitle>
      </div>
      <Switch checked={enabled} disabled={disabled} aria-label={t('skills.enableNamed', { name: skill.name })}
        className="not-data-disabled:cursor-pointer" onCheckedChange={onEnabledChange} />
      <DialogIconClose className="static size-10" />
    </header>
    <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-5 select-text [scrollbar-width:thin] sm:px-7 sm:py-6">
      <DialogDescription className="leading-6 wrap-anywhere">{skill.description}</DialogDescription>
      <div className="my-5 rounded-xl border bg-muted/50 px-4 py-3">
        <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <MessageSquareQuoteIcon aria-hidden="true" className="size-4" />{t('skills.exampleHeading')}
        </p>
        <p className="mt-1.5 leading-6 whitespace-pre-line wrap-anywhere">{skillPrompt(skill, t)}</p>
      </div>
      <Markdown className="skill-instructions" options={markdownOptions}>{skill.instructions}</Markdown>
    </div>
    {error && <p role="alert" className="px-5 pt-3 text-destructive sm:px-7">{t('skills.operationFailed')} {error}</p>}
    <DialogFooter className="shrink-0 flex-row items-center border-t px-5 py-4 sm:px-7">
      {onRemove && <Button variant="destructive" size="sm" disabled={disabled} onClick={onRemove}>{t('skills.remove')}</Button>}
      {copyFeedback && <p role="status" className="min-w-0 text-xs text-muted-foreground">{copyFeedback}</p>}
      <Button size="sm" className="ml-auto" disabled={!onCopy} onClick={onCopy}>
        <CopyIcon aria-hidden="true" />{t('start.copy')}
      </Button>
    </DialogFooter>
  </DialogContent>;
}
