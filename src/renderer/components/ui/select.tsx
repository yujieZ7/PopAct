import { Fragment, type ReactElement, type ReactNode } from 'react';
import { Select as Primitive } from '@base-ui/react/select';
import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { buttonVariants } from './button';
import { selectFieldClassName, selectFieldIconClassName } from './select-field-styles';
import { ViewportTooltip } from '../../viewport-controls/viewport-tooltip';

const popupSpacing = 'border p-1 text-sm';
const itemLayout = 'flex items-center justify-between gap-4 px-3 py-2';

interface SelectProps<T extends string> {
  id?: string;
  label: string;
  placeholder?: string;
  value: T | null;
  items: readonly { label: string; value: T; description?: string; disabled?: boolean; separatorBefore?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
  variant?: 'outline' | 'field';
  trigger?: ReactElement;
  showTooltip?: boolean;
  fitContent?: boolean;
  side?: 'top' | 'bottom';
}

function SelectItemLabel({ children, description }: { children: ReactNode; description?: string }) {
  return <span className={description ? 'grid gap-0.5' : undefined}>
    {children}
    {description && <span className="text-xs text-muted-foreground">{description}</span>}
  </span>;
}

export function Select<T extends string>({
  id, label, placeholder, value, items, onChange, className, disabled, variant = 'outline', trigger, showTooltip, fitContent, side = 'bottom'
}: SelectProps<T>) {
  const field = variant === 'field';
  const triggerClassName = field
    ? cn(selectFieldClassName, 'relative flex h-8 items-center text-left disabled:opacity-50', className)
    : buttonVariants({ variant, className: cn(fitContent && 'w-full', className) });
  const control = trigger
    ? <Primitive.Trigger id={id} aria-label={label} className={fitContent ? 'w-full' : undefined} render={trigger} /> :
    <Primitive.Trigger id={id} aria-label={label} className={triggerClassName}>
      <Primitive.Value placeholder={placeholder} className={field ? 'min-w-0 truncate' : undefined} />
      <Primitive.Icon
        className={field ? cn(selectFieldIconClassName, 'inset-y-0 right-0 grid w-8 place-items-center') : undefined}
        aria-hidden="true"
      >
        <ChevronDownIcon className={field ? 'size-3' : undefined} />
      </Primitive.Icon>
    </Primitive.Trigger>;
  const triggerControl = showTooltip ? <ViewportTooltip label={label}>{control}</ViewportTooltip> : control;
  return <Primitive.Root items={items} value={value} disabled={disabled}
    onValueChange={(next, details) => {
      if (next === null) return;
      // Action triggers start empty and only run when the user chooses an item.
      if (trigger && value === null && details.reason !== 'item-press') return;
      onChange(next);
    }}>
    {fitContent ? <div className="grid w-fit min-w-0 grid-cols-[minmax(0,1fr)]">
      {/* Size the trigger from the menu's widest option, including room for its checkmark. */}
      <div aria-hidden="true" className={cn(popupSpacing, 'invisible col-start-1 row-start-1 h-0 overflow-hidden whitespace-nowrap')}>
        {items.map(item => <span key={item.value} className={itemLayout}>
          <SelectItemLabel description={item.description}>{item.label}</SelectItemLabel>
          <span className="size-4 shrink-0" />
        </span>)}
      </div>
      <div className="col-start-1 row-start-1 min-w-0">{triggerControl}</div>
    </div> : triggerControl}
    <Primitive.Portal>
      <Primitive.Positioner side={side} sideOffset={4} alignItemWithTrigger={false} className="z-50">
        <Primitive.Popup className={cn(popupSpacing, 'max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-lg bg-popover shadow-md',
          fitContent && 'w-(--anchor-width)')}>
          <Primitive.List>{items.map(item => <Fragment key={item.value}>
            {item.separatorBefore && <Primitive.Separator className="my-1 border-t border-border" />}
            <Primitive.Item value={item.value} disabled={item.disabled}
              className={cn(itemLayout, 'cursor-pointer rounded-md outline-none data-highlighted:bg-muted data-disabled:cursor-default data-disabled:opacity-50')}>
              <SelectItemLabel description={item.description}>
                <Primitive.ItemText>{item.label}</Primitive.ItemText>
              </SelectItemLabel>
              <Primitive.ItemIndicator><CheckIcon className="size-4" /></Primitive.ItemIndicator>
            </Primitive.Item>
          </Fragment>)}</Primitive.List>
        </Primitive.Popup>
      </Primitive.Positioner>
    </Primitive.Portal>
  </Primitive.Root>;
}
