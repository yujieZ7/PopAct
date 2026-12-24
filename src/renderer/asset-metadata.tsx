import { useLanguage } from './language';

export function AssetMetadata({ size, source, status }: {
  size: string;
  source: string;
  status?: 'assets.imported' | 'assets.uploading' | 'assets.importing' | 'assets.cloudImportFailed';
}) {
  const { t } = useLanguage();
  const summary = [size, source, status && t(status)].filter(Boolean).join(' · ');
  return <p className="mt-1 wrap-anywhere px-1 text-xs text-muted-foreground">{summary}</p>;
}
