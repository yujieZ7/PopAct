import './pro-render-promo-card.css';
import { Menu } from '@base-ui/react/menu';
import { X } from 'lucide-react';
import { Button } from './components/ui/button';
import { Card, CardAction, CardFooter, CardHeader, CardTitle } from './components/ui/card';
import { useLanguage } from './language';
import { ViewportTooltip } from './viewport-controls/viewport-tooltip';

export function ProRenderPromoCard({ onClose, onDownload }: {
  onClose(): void;
  onDownload(): void;
}) {
  const { t } = useLanguage();
  const closeLabel = t('common.close');
  return <Card size="sm" className="pro-render-promo shadow-none ring-0"
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <CardHeader>
      <CardTitle>{t('export.proRenderTitle')}</CardTitle>
      <CardAction>
        <ViewportTooltip label={closeLabel} delayMs={0}>
          <Menu.Item closeOnClick={false} nativeButton label={closeLabel} aria-label={closeLabel}
            render={<Button type="button" size="icon-xs" variant="ghost" />}
            className="pro-render-promo-close" onClick={onClose}>
            <X className="size-3.5" />
          </Menu.Item>
        </ViewportTooltip>
      </CardAction>
    </CardHeader>
    <CardFooter>
      <Menu.Item nativeButton render={<Button size="sm" />}
        className="pro-render-promo-download" onClick={onDownload}>{t('export.downloadPro')}</Menu.Item>
    </CardFooter>
  </Card>;
}
