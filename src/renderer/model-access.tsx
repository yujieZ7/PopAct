import { Button } from './components/ui/button';
import { useLanguage } from './language';

export interface ModelControls {
  active: boolean;
  selected?: string;
  onDefault: (id: string) => void;
}

export function ModelAccess({ id, name = id, controls }: {
  id: string; name?: string; controls: ModelControls;
}) {
  const { t } = useLanguage();
  if (!controls.active) return null;
  return controls.selected === id
    ? <span className="shrink-0 text-xs font-semibold">{t('api.default')}</span>
    : <Button type="button" variant="link" size="sm" className="api-default-action h-auto cursor-pointer p-0 text-xs text-muted-foreground"
      aria-label={t('api.setNamedDefault', { model: name })} onClick={() => controls.onDefault(id)}>{t('api.setDefault')}</Button>;
}
