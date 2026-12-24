import { SearchIcon } from 'lucide-react';
import { Input } from './components/ui/input';
import { cn } from './lib/utils';

export function WorkspaceSearch({ label, value, onChange, className }: {
  label: string;
  value: string;
  onChange(value: string): void;
  className?: string;
}) {
  return <div className={cn('relative flex min-w-0 items-center', className)}>
    <SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3.5 size-4 text-muted-foreground" />
    <Input className="min-w-20 flex-1 border-input bg-background pl-10" type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} />
  </div>;
}
