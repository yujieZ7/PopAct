import { PackageOpenIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Empty({ title, icon, children, className }: { title: string; icon?: ReactNode; children?: ReactNode; className?: string }) {
  return <section role="status" className={cn(
    'mt-4 grid justify-items-center gap-3 rounded-2xl border bg-muted/30 px-5 py-12 text-center',
    className
  )}>
    {icon ?? <PackageOpenIcon aria-hidden="true" className="size-8 text-muted-foreground" />}
    <h2 className="font-semibold">{title}</h2>{children}
  </section>;
}
