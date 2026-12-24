import type { ModelInputs } from './model-inputs';
import { z } from 'zod';

export const mediaProviders = ['Fal.ai', '火山方舟', 'OpenRouter'] as const;
export const mediaKind = z.enum(['image', 'video']);
export type MediaKind = z.infer<typeof mediaKind>;
export type MediaProvider = typeof mediaProviders[number];
export const mediaEndpoints = { 'Fal.ai': 'https://queue.fal.run', '火山方舟': 'https://ark.cn-beijing.volces.com/api/v3',
  OpenRouter: 'https://openrouter.ai/api/v1' };
export const mediaModelId = z.string().min(1).max(256).regex(/^[a-z0-9][a-z0-9_.:-]*(?:\/[a-z0-9][a-z0-9_.:-]*)*$/i);
export function validManualModelId(provider: string, id: string) {
  if (!mediaModelId.safeParse(id).success) return false;
  // Fal sends the ID as a queue path, not a JSON field.
  return provider !== 'Fal.ai' || /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/.test(id);
}
export const mediaSelection = z.strictObject({ kind: mediaKind, provider: z.enum(mediaProviders) });
export const mediaProfileFields = mediaSelection.extend({
  name: z.string().trim().max(200).optional(), vendor: z.string().trim().max(200).optional(),
  disabledModels: z.array(mediaModelId).max(5000).optional(),
  models: z.array(mediaModelId).max(5000).optional()
});
export const mediaChanges = z.array(mediaProfileFields.extend({
  manualModels: z.array(mediaModelId).max(5000).optional(),
  enabled: z.boolean(), key: z.string().trim().min(1).max(8192).regex(/^[!-~]+$/).optional()
})).max(6);
export const mediaRequest = mediaSelection.extend({
  model: mediaModelId.optional(), requestId: z.uuid(), prompt: z.string().trim().min(1).max(1500)
});
export const startMediaRequest = mediaRequest.extend({ provider: mediaSelection.shape.provider.optional() });
export type StartMediaRequest = z.infer<typeof startMediaRequest>;
export const mediaTarget = mediaSelection.omit({ kind: true }).extend({ model: mediaModelId });
export type MediaTarget = z.infer<typeof mediaTarget>;
export const mediaDefaultChange = z.strictObject({ kind: mediaKind, target: mediaTarget.nullable() });
export type MediaDefaultChange = z.infer<typeof mediaDefaultChange>;
export type MediaRequest = z.infer<typeof mediaRequest>;
export type MediaProfile = z.infer<typeof mediaSelection> & { name: string; vendor: string; models: string[]; modelInputs?: ModelInputs; disabledModels?: string[]; enabled: boolean; hasKey: boolean };
export interface MediaConfiguration {
  profiles: MediaProfile[];
  defaults: Partial<Record<MediaKind, MediaTarget>>;
}

export function mediaDefault(configuration: MediaConfiguration, kind: MediaKind): MediaTarget | undefined {
  const saved = configuration.defaults[kind];
  if (saved) return saved;
  const active = configuration.profiles.filter(profile => profile.kind === kind && profile.enabled && profile.hasKey);
  if (active.length !== 1) return;
  const [profile] = active;
  const model = profile.models.find(id => !profile.disabledModels?.includes(id));
  if (model) return { provider: profile.provider, model };
}

export interface MediaBridge {
  listMediaModels(kind: MediaKind, provider: MediaProvider, key?: string, cursor?: string):
    Promise<{ models: string[]; modelInputs?: ModelInputs; nextCursor: string | null }>;
  mediaSettings(): Promise<MediaConfiguration>;
  saveMediaConfiguration(changes: z.infer<typeof mediaChanges>, setting?: MediaDefaultChange): Promise<MediaConfiguration>;
}
