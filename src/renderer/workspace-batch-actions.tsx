import { useCallback, useState } from 'react';
import { CheckIcon, ListChecksIcon, Trash2Icon } from 'lucide-react';
import { Button } from './components/ui/button';
import { useLanguage } from './language';
import { ViewportTooltip } from './viewport-controls/viewport-tooltip';

export function useCardSelection() {
  const [selectedIds, setSelectedIds] = useState<Set<string> | null>(null);
  const toggleCard = useCallback((id: string) => {
    setSelectedIds(current => {
      if (!current) return current;
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  return { selectedIds, setSelectedIds, toggleCard };
}

export function CardSelectionMark({ selected }: { selected: boolean }) {
  return <span aria-hidden="true" className="pointer-events-none absolute top-5 right-5 grid size-5 place-items-center rounded border border-ring bg-background data-selected:border-primary data-selected:bg-primary data-selected:text-primary-foreground" data-selected={selected || undefined}>
      {selected && <CheckIcon className="size-4" />}
    </span>;
}

export function WorkspaceBatchActions({ selection, visibleIds, selectedCount, countLabel, disabled, hasItems, onDelete, variant = 'outline' }: {
  selection: ReturnType<typeof useCardSelection>;
  visibleIds: string[];
  selectedCount: number;
  countLabel: string;
  disabled: boolean;
  hasItems: boolean;
  variant?: 'outline' | 'ghost';
  onDelete: (trigger: HTMLButtonElement) => void;
}) {
  const { t } = useLanguage();
  const { selectedIds, setSelectedIds } = selection;
  const visibleSelected = selectedIds ? visibleIds.filter(id => selectedIds.has(id)).length : 0;
  const allVisibleSelected = visibleIds.length > 0 && visibleSelected === visibleIds.length;

  function toggleVisible() {
    const next = new Set(selectedIds);
    for (const id of visibleIds) {
      if (allVisibleSelected) next.delete(id);
      else next.add(id);
    }
    setSelectedIds(next);
  }

  const selectionLabel = t(selectedIds ? 'projects.exitSelection' : 'projects.batchActions');
  return <>
    {selectedIds && !disabled && <>
      <label className="flex shrink-0 items-center gap-2 text-sm">
        <input type="checkbox" checked={allVisibleSelected} disabled={!visibleIds.length}
          ref={input => { if (input) input.indeterminate = visibleSelected > 0 && !allVisibleSelected; }}
          onChange={toggleVisible} />{t('common.selectAll')}
      </label>
      <span role="status" className="shrink-0 text-sm text-muted-foreground">{countLabel}</span>
      <Button variant="destructive" size="sm" disabled={!selectedCount}
        onClick={event => onDelete(event.currentTarget)}>
        <Trash2Icon />{t('projects.deleteSelected')}
      </Button>
    </>}
    <ViewportTooltip label={selectionLabel}>
      <Button variant={variant} className={variant === 'ghost' ? 'text-muted-foreground' : undefined}
        size="icon" aria-label={selectionLabel} aria-pressed={selectedIds !== null}
        disabled={disabled || (!selectedIds && !hasItems)} onClick={() => setSelectedIds(selectedIds ? null : new Set<string>())}>
        <ListChecksIcon />
      </Button>
    </ViewportTooltip>
  </>;
}
