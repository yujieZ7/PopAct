import type { InputType } from '../shared/model-inputs';
import { Badge } from './components/ui/badge';
import { useLanguage } from './language';

const names = { text: 'api.inputText', image: 'api.inputImage', video: 'api.inputVideo', audio: 'api.inputAudio' } as const;

export function ModelInputLabel({ inputs, needsKey, adapterInput }: {
  inputs?: InputType[]; needsKey?: boolean; adapterInput?: InputType;
}) {
  const { t } = useLanguage();
  const types = Array.isArray(inputs) ? inputs.map(type => t(names[type])).join(' / ') : '';
  const label = needsKey ? t('api.inputsAfterKey')
    : types ? t('api.modelInputs', { types })
    : adapterInput ? t('api.adapterInput', { types: t(names[adapterInput]) }) : t('api.inputHint');
  return <Badge variant="secondary" className="h-auto max-w-full text-center font-normal whitespace-normal text-muted-foreground">{label}</Badge>;
}
