import { z } from 'zod';

export const inputType = z.enum(['text', 'image', 'video', 'audio']);
export type InputType = z.infer<typeof inputType>;
export type ModelInputs = Record<string, InputType[]>;

// Positive evidence only. A partial catalog never implies a model lacks other capabilities.
export function declaredInputs(values: unknown): InputType[] {
  if (!Array.isArray(values)) return [];
  const types = values.map(value => typeof value === 'string' ? value : value?.type)
    .filter((value): value is string => typeof value === 'string').map(value => value.toLowerCase());
  return inputType.options.filter(type => types.includes(type));
}
