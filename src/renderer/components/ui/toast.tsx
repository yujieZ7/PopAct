import { XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { useLanguage } from '../../language';
import { ViewportTooltip } from '../../viewport-controls/viewport-tooltip';
import { Button } from './button';

interface ToastProps {
  children: ReactNode;
  onClose: () => void;
  className?: string;
  role?: 'status' | 'alert';
}

// Keep one stack across page changes and renderer hot updates.
const windowToasts = document.getElementById('window-toasts') ?? document.createElement('div');
if (!windowToasts.isConnected) {
  windowToasts.id = 'window-toasts';
  document.body.append(windowToasts);
}

export function WindowToast(props: ToastProps) {
  return createPortal(<Toast {...props} />, windowToasts);
}

export function Toast({ children, onClose, className, role = 'status' }: ToastProps) {
  const { t } = useLanguage();
  const closeLabel = t('common.close');
  return <div data-slot="toast" className={cn(
    'flex max-w-full items-center gap-2 rounded-lg bg-primary py-2 pr-2 pl-4 text-sm text-primary-foreground shadow-md',
    className
  )}>
    <span role={role} aria-atomic="true" className="min-w-0 flex-1 wrap-anywhere">{children}</span>
    <ViewportTooltip label={closeLabel}>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={closeLabel}
        className="pointer-events-auto hover:bg-current/15 hover:text-current dark:hover:bg-current/15"
        onClick={onClose}><XIcon aria-hidden="true" /></Button>
    </ViewportTooltip>
  </div>;
}
