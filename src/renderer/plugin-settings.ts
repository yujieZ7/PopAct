import { generationProviders, generationDefaults, configurableGenerationProviders,
  type GenerationProvider, type GenerationProfile, type GenerationProfileSettings } from '../shared/generation-profiles';

export const providers = generationProviders;
export type Provider = GenerationProvider;
export type Profile = GenerationProfile;
export type PluginSettings = GenerationProfileSettings;

export function blankProfile(provider: Provider): Profile {
  return { id: '', provider, name: '', vendor: provider === 'Custom' ? '' : provider,
    endpoint: generationDefaults[provider].endpoint, model: '' };
}

export function readSettings(raw: string | null): PluginSettings {
  if (raw) {
    try {
      const data = JSON.parse(raw);
      if (Array.isArray(data?.profiles)) {
        const profiles: Profile[] = [];
        for (const p of data.profiles) {
          if (p && providers.includes(p.provider) && typeof p.id === 'string' && p.id &&
            [p.name, p.vendor, p.endpoint, p.model].every(value => typeof value === 'string')) {
            const models = Array.isArray(p.models) && p.models.includes(p.model) && p.models.every((id: unknown) => typeof id === 'string')
              ? { models: [...new Set<string>(p.models)] } : {};
            const ids = models.models ?? [p.model];
            const profile: Profile = { id: p.id, provider: p.provider, name: p.name, vendor: p.vendor, endpoint: p.endpoint, model: p.model, ...models };
            if (p.provider === 'Custom') {
              if (p.modelOutputs && typeof p.modelOutputs === 'object') profile.modelOutputs = Object.fromEntries(
                Object.entries(p.modelOutputs).filter((pair): pair is [string, '3d' | 'other'] =>
                  ids.includes(pair[0]) && (pair[1] === '3d' || pair[1] === 'other')));
              if (p.modelInputs && typeof p.modelInputs === 'object') profile.modelInputs = Object.fromEntries(
                Object.entries(p.modelInputs).filter((pair): pair is [string, 'text' | 'image' | 'both'] =>
                  ids.includes(pair[0]) && (pair[1] === 'text' || pair[1] === 'image' || pair[1] === 'both')));
            }
            profiles.push(profile);
          }
        }
        return { profiles, defaultId: profiles.some(p => p.id === data.defaultId) ? data.defaultId : null };
      }
    } catch {
      // An unreadable preference starts with unconfigured providers.
    }
  }
  return {
    defaultId: null,
    profiles: configurableGenerationProviders.map(provider => ({ ...blankProfile(provider), id: provider, name: provider }))
  };
}

export function saveCustomProfile(settings: PluginSettings, draft: Profile): PluginSettings {
  const profile = {
    ...draft, id: draft.id || crypto.randomUUID(), name: draft.name.trim(), vendor: draft.vendor.trim(),
    endpoint: draft.endpoint.trim(), model: draft.model.trim()
  };
  const exists = settings.profiles.some(item => item.id === profile.id);
  const profiles = exists ? settings.profiles.map(item => item.id === profile.id ? profile : item) : [...settings.profiles, profile];
  return { profiles, defaultId: profile.id };
}

// Materialize old credentials-free profiles before an Agent can use the selected source.
// A damaged custom preference remains a custom selection until the user repairs it.
export function legacyGenerationSettings(raw: string | null): PluginSettings {
  if (raw === null) return readSettings(null);
  try {
    const stored = JSON.parse(raw);
    const generation = stored.services ? stored.services.generation : stored;
    if (stored.services && generation === undefined) return readSettings(null);
    const retained = Array.isArray(generation.profiles) ? generation.profiles.filter((p: { provider?: string }) => p?.provider !== 'Lux3D') : [];
    const retiredDefault = generation.profiles?.some((p: { provider?: string; id?: string }) => p?.provider === 'Lux3D' && p.id === generation.defaultId);
    const parsed = readSettings(JSON.stringify({ ...generation, profiles: retained }));
    if (Array.isArray(generation.profiles) && retained.length === parsed.profiles.length &&
        (retiredDefault || generation.defaultId === null || generation.defaultId === parsed.defaultId)) {
      return { ...parsed, profiles: parsed.profiles.map(p => !p.endpoint && !p.model ?
        { ...p, endpoint: generationDefaults[p.provider].endpoint } : p) };
    }
  } catch { /* Preserve the affected source for explicit editing. */ }
  const unavailable = { ...blankProfile('Custom'), id: 'unavailable-source', name: 'Custom' };
  return { defaultId: unavailable.id, profiles: [...readSettings(null).profiles, unavailable] };
}

export type ServiceId = 'generation' | 'image' | 'video';
