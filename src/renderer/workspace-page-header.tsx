import type { ReactNode } from 'react';
import { TabsList, TabsTrigger } from './components/ui/tabs';
import { WorkspaceSearch } from './workspace-search';

interface ListSearch {
  label: string;
  value: string;
  onChange(value: string): void;
}

export function WorkspacePageHeader({ title, description, search, actions, listActions, filters, children }: {
  title: string;
  description: string;
  search?: ListSearch;
  actions?: ReactNode;
  listActions?: ReactNode;
  filters?: ReactNode;
  children?: ReactNode;
}) {
  return <header className="workspace-page-header @container grid grid-cols-1 gap-3 bg-background pb-5">
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="min-w-0 flex-[1_1_16rem] space-y-1">
        <h1 className="font-heading text-2xl leading-8 font-bold tracking-tight">{title}</h1>
        <p className="text-sm leading-5 text-muted-foreground">{description}</p>
      </div>
      {(search || actions) && <div className="ml-auto flex min-w-0 items-center justify-end gap-2">
        {search && <WorkspaceSearch {...search} className="w-[clamp(10rem,25cqi,14rem)]" />}
        {actions}
      </div>}
    </div>
    {(children || listActions) && <div className="-mx-1 flex min-w-0 items-center justify-end-safe gap-2 overflow-x-auto p-1 whitespace-nowrap">
      {children && <div className="mr-auto min-w-28 overflow-x-auto">{children}</div>}
      {listActions}
    </div>}
    {filters}
  </header>;
}

export function WorkspaceTabs({ label, options }: { label: string; options: { value: string; label: string }[] }) {
  return <TabsList aria-label={label} className="w-max border-0">
    {options.map(option => <TabsTrigger key={option.value} value={option.value}
      className="h-10 cursor-pointer rounded-full border-0 font-medium -outline-offset-2 hover:text-foreground data-active:bg-muted">
      {option.label}
    </TabsTrigger>)}
  </TabsList>;
}
