import type { InputType, ModelInputs } from './model-inputs';
import hosts from './deployment-hosts.json';

export const nativeGenerationProviders = ['Tripo', 'Meshy', 'Fal.ai', '火山方舟'] as const;
export const configurableGenerationProviders = nativeGenerationProviders;
export type ConfigurableGenerationProvider = typeof configurableGenerationProviders[number];
export const generationProviders = [...nativeGenerationProviders, 'Custom'] as const;
export const providerIds = { Tripo: 'tripo', Meshy: 'meshy', 'Fal.ai': 'fal', '火山方舟': 'ark', Custom: 'custom' } as const;
export type GenerationProvider = typeof generationProviders[number];
export type NativeGenerationProvider = typeof nativeGenerationProviders[number];
export const TRIPO_DEFAULT_ENDPOINT = 'https://openapi.tripo3d.ai/v3';
export const TRIPO_DEFAULT_MODEL = 'v3.1-20260211';

export const generationDefaults = {
  Tripo: { endpoint: TRIPO_DEFAULT_ENDPOINT, model: TRIPO_DEFAULT_MODEL },
  Meshy: { endpoint: 'https://api.meshy.ai/openapi', model: 'meshy-7.1' },
  'Fal.ai': { endpoint: 'https://queue.fal.run', model: 'meshy/v7.1' },
  '火山方舟': { endpoint: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed3d-2-0-260328' },
  Custom: { endpoint: '', model: '' }
};

export function isConfigurableProvider(provider: GenerationProvider): provider is ConfigurableGenerationProvider {
  return configurableGenerationProviders.some(candidate => candidate === provider);
}

export function isConfigurableGenerationProfile<T extends Pick<GenerationProfile, 'provider' | 'endpoint'>>(
  profile: T
): profile is T & { provider: ConfigurableGenerationProvider } {
  if (!isConfigurableProvider(profile.provider)) return false;
  if (profile.provider === 'Fal.ai' || profile.provider === '火山方舟') return profile.endpoint === generationDefaults[profile.provider].endpoint;
  try {
    normalizeGenerationEndpoint(profile.endpoint, profile.provider);
    return true;
  } catch { return false; }
}

export function generationProtocol(endpoint: string, provider?: GenerationProvider): 'native' | 'responses' {
  if (provider === 'Custom') return 'responses';
  const url = new URL(endpoint);
  const path = url.pathname.replace(/\/+$/, '');
  const isGateway = url.hostname === hosts.responsesGateway && (!path || path === '/v1');
  return isGateway || path.endsWith('/v1/responses') ? 'responses' : 'native';
}

export function normalizeGenerationEndpoint(value: string, provider: GenerationProvider) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('INVALID_ENDPOINT'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('INVALID_ENDPOINT');
  const path = url.pathname.replace(/\/+$/, '');
  if (!path && provider !== 'Custom' && url.hostname === hosts.responsesGateway) return url.origin + '/v1';
  if (!path && provider === 'Tripo') return url.origin + '/v3';
  if (provider === 'Meshy' && url.hostname === 'api.meshy.ai' && (!path || /^\/openapi\/v[12]$/.test(path)))
    return url.origin + '/openapi';
  return url.origin + path;
}

export interface GenerationProfile {
  id: string;
  provider: GenerationProvider;
  name: string;
  vendor: string;
  endpoint: string;
  model: string;
  models?: string[];
  disabledModels?: string[];
  modelInputs?: Record<string, ModelInputSupport>;
  modelOutputs?: Record<string, GatewayOutput>;
  revision?: number;
  hasKey?: boolean;
}

export function addedModels(profile: Pick<GenerationProfile, 'model' | 'models'>): string[] {
  const models = profile.models ?? (profile.model ? [profile.model] : []);
  // Old catalogs stored their first choice separately from the order in the picker.
  return models[0] !== profile.model && models.includes(profile.model)
    ? [profile.model, ...models.filter(id => id !== profile.model)] : models;
}

export type GatewayOutput = '3d' | 'other';
export interface GatewayModel { id: string; owner?: string; output?: GatewayOutput; input?: ModelInputSupport; inputs?: InputType[] }

export type ModelInputSupport = 'both' | 'text' | 'image';
export function falEndpointMode(id: string): 'text' | 'image' | undefined {
  if (id.endsWith('/image-to-3d') || id === 'fal-ai/trellis') return 'image';
  if (id.endsWith('/text-to-3d')) return 'text';
}
export type GenerationAccess = 'disabled' | 'enabled' | 'default';

export interface GenerationProfileSettings {
  profiles: GenerationProfile[];
  defaultId: string | null;
  /** Older catalogs enabled only their default. A null ID means no default. */
  enabledIds?: (string | null)[];
}

export interface GenerationProfileBatch {
  profiles: { profile: GenerationProfile; key?: string; access: GenerationAccess }[];
}

export function enabledGenerationIds(settings: Pick<GenerationProfileSettings, 'defaultId' | 'enabledIds'>) {
  return (settings.enabledIds ?? [settings.defaultId]).filter((id): id is string => id !== null);
}

export type GenerationSource = {
  kind: 'custom';
  profileId: string;
  profileName: string;
  revision: number;
  provider: GenerationProvider;
  endpoint: string;
  model: string;
  inputSupport?: ModelInputSupport;
  hasKey: boolean;
};

export interface GenerationProfileBridge {
  initializeGenerationProfiles(legacy: GenerationProfileSettings): Promise<GenerationProfileSettings>;
  generationProfiles(): Promise<GenerationProfileSettings>;
  listFalModelInputs(kind: '3d' | 'image' | 'video', ids: string[]): Promise<ModelInputs>;
  listNativeGenerationModels(provider: ConfigurableGenerationProvider, profileId?: string, key?: string): Promise<GatewayModel[]>;
  saveGenerationProfile(profile: GenerationProfile, key?: string, access?: GenerationAccess): Promise<GenerationProfileSettings>;
  saveGenerationProfiles(batch: GenerationProfileBatch): Promise<GenerationProfileSettings>;
}
