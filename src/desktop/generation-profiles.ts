import { safeStorage } from 'electron';
import { listNativeGenerationModels } from './native-model-catalog';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { addedModels, enabledGenerationIds, generationDefaults, generationProviders, isConfigurableProvider, isConfigurableGenerationProfile, normalizeGenerationEndpoint,
  type ConfigurableGenerationProvider, type GenerationAccess, type GenerationProfile, type GenerationProfileSettings, type GenerationSource } from '../shared/generation-profiles';

const provider = z.enum(generationProviders);
const metadata = z.object({
  id: z.string().min(1).max(160), provider, name: z.string().max(200), vendor: z.string().max(200),
  endpoint: z.string().max(2048), model: z.string().max(256), models: z.array(z.string().trim().min(1).max(256)).optional(),
  disabledModels: z.array(z.string().min(1).max(256)).max(5000).optional(),
  modelInputs: z.record(z.string(), z.enum(['both', 'text', 'image'])).optional(),
  modelOutputs: z.record(z.string(), z.enum(['3d', 'other'])).optional(),
  revision: z.number().int().positive().optional()
});
const revision = metadata.extend({ revision: z.number().int().positive(), key: z.string().optional() });
const fileSchema = z.object({ version: z.literal(1), defaultId: z.string().nullable(),
  enabledIds: z.array(z.string().nullable()).optional(), revisions: z.array(revision.extend({ provider: z.enum([...generationProviders, 'Lux3D']) })) });
const accessSchema = z.enum(['disabled', 'enabled', 'default']);
const profileBatch = z.strictObject({
  profiles: z.array(z.strictObject({ profile: metadata, key: z.string().optional(), access: accessSchema }))
}).refine(batch => new Set(batch.profiles.map(item => item.profile.id)).size === batch.profiles.length, 'Duplicate profile IDs.');
const payload = z.object({ profileId: z.string(), revision: z.number(), provider, endpoint: z.string(), key: z.string().min(1) });
type ProfileRevision = z.infer<typeof revision>;
type Catalog = z.infer<typeof fileSchema>;
const blank = (): Catalog => ({ version: 1, defaultId: null, revisions: [] });

function supportedRevision(profile: Catalog['revisions'][number]): profile is ProfileRevision {
  return profile.provider !== 'Lux3D';
}

function current(state: Catalog, id: string) {
  for (let i = state.revisions.length - 1; i >= 0; i--) {
    const profile = state.revisions[i];
    if (profile.id === id) return supportedRevision(profile) ? profile : undefined;
  }
}

function suppliedKey(key?: string) {
  if (key !== undefined && (typeof key !== 'string' || key.length > 8192 || /[\u0000-\u001f\u007f]/.test(key)))
    throw new Error('INVALID_API_KEY');
  return key?.trim() || undefined;
}

function editorProfile({ key, ...profile }: ProfileRevision): GenerationProfile {
  // Earlier installs seeded one untouched profile per provider, without a model selection.
  if (!key && profile.models === undefined && isConfigurableProvider(profile.provider)) {
    const defaults = generationDefaults[profile.provider];
    if (!profile.endpoint && !profile.model) profile.endpoint = defaults.endpoint;
    if (profile.id === profile.provider && profile.revision === 1 && profile.model === defaults.model &&
        profile.endpoint === defaults.endpoint && profile.name === profile.provider) profile.model = '';
  }
  const ordered = profile.models ? { models: addedModels(profile) } : undefined;
  return { ...profile, ...ordered, hasKey: !!key };
}

// Keep inactive revisions and their encrypted credentials available to accepted tasks.
function withSupportedAccess(state: Catalog): Catalog {
  const enabledIds = enabledGenerationIds(state).filter(id => {
    const profile = current(state, id);
    return !!profile && isConfigurableGenerationProfile(profile);
  });
  const defaultId = state.defaultId !== null && enabledIds.includes(state.defaultId) ? state.defaultId : enabledIds[0] ?? null;
  return { ...state, defaultId, enabledIds };
}

function view(state: Catalog): GenerationProfileSettings {
  const profiles = new Map<string, ProfileRevision>();
  for (const version of state.revisions) {
    if (supportedRevision(version)) profiles.set(version.id, version);
    else profiles.delete(version.id);
  }
  return {
    profiles: [...profiles.values()].map(editorProfile).filter(isConfigurableGenerationProfile),
    defaultId: state.defaultId,
    enabledIds: enabledGenerationIds(state)
  };
}

function withAccess(state: Catalog, id: string, access: GenerationAccess): Catalog {
  accessSchema.parse(access);
  const ids = new Set(enabledGenerationIds(state));
  if (access === 'disabled') ids.delete(id);
  else ids.add(id);
  const enabledIds = [...ids];
  let defaultId = state.defaultId;
  if (access === 'default') defaultId = id;
  else if (defaultId === id) {
    const alternatives = enabledIds.filter(other => other !== id);
    defaultId = alternatives.length ? alternatives[0] : enabledIds[0] ?? null;
  } else if (defaultId === null || !ids.has(defaultId)) defaultId = enabledIds[0] ?? null;
  return { ...state, defaultId, enabledIds };
}

interface SecretStore { seal(value: string): string; open(value: string): string }
export const platformSecrets: SecretStore = {
  seal(value) {
    if (!safeStorage.isEncryptionAvailable() ||
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
      throw new Error('SECURE_STORAGE_UNAVAILABLE');
    return safeStorage.encryptString(value).toString('base64');
  },
  open(value) { return safeStorage.decryptString(Buffer.from(value, 'base64')); }
};

// Only the trusted main process reads keys. Task records keep just profile ID and immutable revision.
export class GenerationProfiles {
  private serial: Promise<void> = Promise.resolve();
  private cache?: Catalog;
  constructor(private readonly filename: string, private readonly secrets: SecretStore = platformSecrets) {}

  private run<T>(action: () => Promise<T>): Promise<T> {
    const op = this.serial.then(action);
    this.serial = op.then(() => undefined, () => undefined);
    return op;
  }
  private async readFile(): Promise<Catalog | undefined> {
    if (this.cache) return this.cache;
    try { return this.cache = withSupportedAccess(fileSchema.parse(JSON.parse(await readFile(this.filename, 'utf8')))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  private async load(): Promise<Catalog> {
    const state = await this.readFile();
    if (!state) throw new Error('GENERATION_SOURCE_NOT_READY');
    return state;
  }
  private async persist(state: Catalog) {
    await mkdir(dirname(this.filename), { recursive: true, mode: 0o700 });
    const temporary = this.filename + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx', flush: true });
      await rename(temporary, this.filename);
      this.cache = state;
    } finally { await rm(temporary, { force: true }); }
  }
  initialize(legacy: GenerationProfileSettings): Promise<GenerationProfileSettings> {
    return this.run(async () => {
      const stored = await this.readFile();
      if (stored) return view(stored);
      const input = z.object({
        defaultId: z.string().nullable(), enabledIds: z.array(z.string().nullable()).optional(), profiles: z.array(metadata)
      }).parse(legacy);
      const state = blank();
      state.defaultId = input.defaultId;
      state.enabledIds = input.enabledIds;
      state.revisions = input.profiles.map(profile => {
        let endpoint = '';
        if (profile.endpoint) {
          try { endpoint = normalizeGenerationEndpoint(profile.endpoint, profile.provider); }
          catch { /* Legacy URLs may contain inline credentials. Require an explicit replacement. */ }
        }
        return { ...profile, endpoint, revision: 1 };
      });
      if (new Set(state.revisions.map(p => p.id)).size !== state.revisions.length ||
          state.defaultId !== null && !current(state, state.defaultId)) throw new Error('INVALID_LEGACY_PROFILE');
      const supported = withSupportedAccess(state);
      await this.persist(supported);
      return view(supported);
    });
  }
  settings() { return this.run(async () => view(await this.load())); }

  async listModels(provider: ConfigurableGenerationProvider, profileId?: string, key?: string) {
    if (provider !== '火山方舟') return listNativeGenerationModels(provider);
    const apiKey = suppliedKey(key) ?? await this.run(async () => {
      const profile = profileId && current(await this.load(), profileId);
      if (!profile || profile.provider !== provider || !isConfigurableGenerationProfile(profile))
        throw new Error('API_KEY_REQUIRED');
      return this.decrypt(profile);
    });
    return listNativeGenerationModels(provider, apiKey);
  }

  isEnabled(id: string | null, binding?: Pick<GenerationProfile, 'provider' | 'endpoint' | 'revision'>) {
    return this.run(async () => {
      const state = await this.load();
      if (id === null || !enabledGenerationIds(state).includes(id)) return false;
      if (!binding) return true;
      const profile = current(state, id);
      return !!profile && isConfigurableGenerationProfile(binding) && profile.revision === binding.revision
        && profile.provider === binding.provider && profile.endpoint === binding.endpoint;
    });
  }
  candidates(): Promise<GenerationSource[]> {
    return this.run(async () => {
      const state = await this.load();
      const ids = enabledGenerationIds(state);
      const ordered = state.defaultId !== null && ids.includes(state.defaultId) ? [state.defaultId, ...ids.filter(id => id !== state.defaultId)] : ids;
      const result: GenerationSource[] = [];
      for (const id of ordered) {
        const p = current(state, id);
        if (!p) throw new Error('GENERATION_PROFILE_MISSING');
        for (const model of addedModels(p).filter(id => !p.disabledModels?.includes(id))) result.push({ kind: 'custom', profileId: id, profileName: p.name, revision: p.revision,
          provider: p.provider, endpoint: p.endpoint, model, hasKey: !!p.key, inputSupport: p.modelInputs?.[model] ?? 'both' });
      }
      return result;
    });
  }
  private decrypt(p: ProfileRevision) {
    if (!p.key) throw new Error('API_KEY_REQUIRED');
    try {
      const record = payload.parse(JSON.parse(this.secrets.open(p.key)));
      if (record.profileId === p.id && record.revision === p.revision && record.endpoint === p.endpoint && record.provider === p.provider)
        return record.key;
    } catch { /* The binding and keychain failure both require re-entering the key. */ }
    throw new Error('API_KEY_UNAVAILABLE');
  }
  credentials(profileId: string, number: number, model?: string) {
    return this.run(async () => {
      const state = await this.load();
      const p = state.revisions.find(v => v.id === profileId && v.revision === number);
      if (!p || !supportedRevision(p)) throw new Error('GENERATION_PROFILE_MISSING');
      if (model !== undefined && model !== p.model && !addedModels(p).includes(model))
        throw new Error('GENERATION_MODEL_MISSING');
      return { profileId, revision: number, provider: p.provider, endpoint: p.endpoint, model: model ?? p.model, apiKey: this.decrypt(p) };
    });
  }
  save(input: GenerationProfile, apiKey?: string, access?: GenerationAccess): Promise<GenerationProfileSettings> {
    return this.run(async () => {
      const state = await this.load();
      const next = this.applyProfile(state, input, apiKey, access);
      if (next !== state) await this.persist(next);
      return view(next);
    });
  }

  saveAll(input: unknown): Promise<GenerationProfileSettings> {
    return this.run(async () => {
      const batch = profileBatch.parse(input);
      const state = await this.load();
      let next = state;
      for (const { profile, key, access } of batch.profiles) {
        next = this.applyProfile(next, profile, key, access, access === 'disabled');
      }
      if (next !== state) await this.persist(next);
      return view(next);
    });
  }

  private applyProfile(state: Catalog, input: GenerationProfile, apiKey?: string, access?: GenerationAccess,
    allowIncomplete = false): Catalog {
    const p = metadata.parse(input);
    if (!isConfigurableProvider(p.provider)) throw new Error('UNSUPPORTED_PROVIDER');
    p.endpoint = normalizeGenerationEndpoint(p.endpoint, p.provider);
    if (!isConfigurableGenerationProfile(p)) throw new Error('INVALID_ENDPOINT');
    p.name = p.name.trim();
    p.model = p.model.trim();
    p.vendor = p.vendor.trim();
    if (p.models) {
      p.models = [...new Set(p.models)];
      p.model = p.models[0] ?? '';
    }
    if (!allowIncomplete && (!p.name || !p.model)) throw new Error('INVALID_PROFILE');
    // An explicit empty model list distinguishes a saved draft from a legacy preset.
    if (allowIncomplete && !p.model) p.models = [];
    const models = addedModels(p);
    if (p.disabledModels) {
      p.disabledModels = p.disabledModels.filter(id => models.includes(id));
      if (!allowIncomplete && !models.some(id => !p.disabledModels?.includes(id))) throw new Error('INVALID_PROFILE');
    }
    if (p.modelOutputs || (p.modelInputs && Object.keys(p.modelInputs).some(id => !models.includes(id))))
      throw new Error('INVALID_PROFILE');
    const previous = current(state, p.id);
    if (previous?.revision !== p.revision) throw new Error('PROFILE_CONFLICT');
    const next = access === undefined && previous ? state : withAccess(state, p.id, access ?? 'enabled');
    const sameBinding = !!previous && previous.provider === p.provider && previous.endpoint === p.endpoint;
    const supplied = suppliedKey(apiKey);
    const sameModels = previous && JSON.stringify(addedModels(previous)) === JSON.stringify(models) &&
      JSON.stringify(previous.disabledModels ?? []) === JSON.stringify(p.disabledModels ?? []);
    const sameFields = previous?.name === p.name && previous.vendor === p.vendor && previous.model === p.model;
    const sameInputs = JSON.stringify(previous?.modelInputs) === JSON.stringify(p.modelInputs);
    if (sameBinding && sameFields && sameModels && sameInputs && (previous?.key || allowIncomplete) && !supplied) return next;
    const number = (previous?.revision ?? 0) + 1;
    const secret = supplied ?? (sameBinding && previous.key ? this.decrypt(previous) : undefined);
    if (!secret && !allowIncomplete) throw new Error('API_KEY_REQUIRED');
    const key = secret && this.secrets.seal(JSON.stringify({ profileId: p.id, revision: number, provider: p.provider,
      endpoint: p.endpoint, key: secret }));
    return { ...next, revisions: [...state.revisions, { ...p, revision: number, key }] };
  }
}
