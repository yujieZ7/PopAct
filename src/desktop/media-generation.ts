import { inputType } from '../shared/model-inputs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { mediaChanges, mediaDefault, mediaDefaultChange, mediaKind, mediaModelId, mediaProfileFields, mediaRequest,
  mediaSelection, mediaTarget, startMediaRequest, validManualModelId, type MediaConfiguration, type MediaKind,
  type MediaProfile, type MediaProvider, type MediaRequest, type StartMediaRequest } from '../shared/media-generation';
import { mediaCatalog, type CatalogModel } from './media-catalog';
import { GenerationJournal } from './generation-journal';
import { platformSecrets } from './generation-profiles';
import { pollMedia, saveMedia, submitMedia } from './media-provider';
import { ModelGenerationError } from '../shared/model-generation';
import { error } from './provider-transport';

const profile = mediaProfileFields.extend({
  modelInputs: z.record(mediaModelId, z.array(inputType)).optional(),
  enabled: z.boolean(), imageOnlyModels: z.array(mediaModelId).optional(), sealedKey: z.string().optional() });
const job = mediaSelection.extend({
  requestId: z.uuid(), fingerprint: z.string(), model: z.string(), key: z.string().optional(),
  status: z.enum(['submitting', 'pending', 'downloading', 'completed', 'failed', 'submission_unknown']),
  remote: z.object({ id: z.string(), path: z.string() }).optional(),
  output: z.string().optional(), path: z.string().optional(), reason: z.string().optional()
});
type Job = z.infer<typeof job>;
const settings = z.object({ profiles: z.array(profile), defaults: z.partialRecord(mediaKind, mediaTarget) });
type Settings = z.infer<typeof settings>;
const legacyModels: Record<MediaProvider, Record<MediaKind, string>> = {
  'Fal.ai': { image: 'fal-ai/flux/schnell', video: 'wan/v2.6/text-to-video' },
  '火山方舟': { image: 'doubao-seedream-5-0-pro-260628', video: 'doubao-seedance-2-0-mini-260615' },
  OpenRouter: { image: 'google/gemini-2.5-flash-image', video: 'google/veo-3.1' }
};

function readSettings(value: unknown): Settings {
  if (!Array.isArray(value)) return settings.parse(value);
  const profiles = z.array(profile).parse(value);
  return { profiles: profiles.map(item => ({ ...item, models: item.models ?? [legacyModels[item.provider][item.kind]] })), defaults: {} };
}
const history = z.array(job);
function requestFingerprint(input: MediaRequest) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export class MediaGeneration {
  private readonly settings: GenerationJournal<Settings>;
  private readonly history: GenerationJournal<Job[]>;
  private readonly catalogs = new Map<string, Map<string, CatalogModel>>();
  private readonly busy = new Set<string>();
  private readonly arkCatalogs = new Map<MediaKind, { binding: string; models: Map<string, CatalogModel> }>();

  constructor(directory: string, private readonly folders: Record<MediaKind, string>, private readonly secrets = platformSecrets) {
    this.settings = new GenerationJournal(join(directory, 'profiles.json'), readSettings, () => ({ profiles: [], defaults: {} }));
    this.history = new GenerationJournal(join(directory, 'tasks.json'), value => history.parse(value), () => []);
  }

  async listModels(kind: MediaKind, provider: MediaProvider, key?: string, cursor?: string) {
    mediaSelection.parse({ kind, provider });
    z.string().min(1).max(1024).optional().parse(cursor);
    // Reserve a separate cache before reading the saved key so late responses cannot affect another account.
    const ark = provider === '火山方舟' ? { binding: '', models: new Map<string, CatalogModel>() } : undefined;
    if (ark) {
      const previous = this.arkCatalogs.get(kind);
      this.arkCatalogs.set(kind, ark);
      if (!key) {
        const profile = (await this.settings.read()).profiles.find(p => p.provider === provider && p.kind === kind);
        if (profile?.sealedKey) key = this.secrets.open(profile.sealedKey);
      }
      if (!key) throw error('API_KEY_REQUIRED');
      ark.binding = createHash('sha256').update(key).digest('hex');
      if (previous?.binding === ark.binding) ark.models = new Map(previous.models);
    }
    const { models: entries, nextCursor } = await mediaCatalog(kind, provider, key, cursor);
    const valid = entries.filter(m => mediaModelId.safeParse(m.id).success);
    const cacheKey = provider + ':' + kind;
    const cache = ark?.models ?? this.catalogs.get(cacheKey) ?? new Map<string, CatalogModel>();
    for (const model of valid) cache.set(model.id, model);
    if (!ark) this.catalogs.set(cacheKey, cache);
    const modelInputs = Object.fromEntries(valid.filter(m => m.inputs?.length).map(m => [m.id, m.inputs!]));
    return { models: [...new Set(valid.map(m => m.id))].sort(), nextCursor,
      ...(Object.keys(modelInputs).length ? { modelInputs } : {}) };
  }

  async configuration(): Promise<MediaConfiguration> {
    return this.publicConfiguration(await this.settings.read());
  }

  async profiles(): Promise<MediaProfile[]> {
    return (await this.configuration()).profiles;
  }

  private publicConfiguration({ profiles, defaults }: Settings): MediaConfiguration {
    return { profiles: this.publicProfiles(profiles), defaults };
  }

  private publicProfiles(profiles: z.infer<typeof profile>[]): MediaProfile[] {
    return profiles.map(({ kind, provider, enabled, sealedKey, name, vendor, models, disabledModels, modelInputs }) => ({
      ...(modelInputs ? { modelInputs } : {}),
      ...(disabledModels?.length ? { disabledModels } : {}),
      kind, provider, enabled, hasKey: !!sealedKey, name: name ?? provider, vendor: vendor ?? provider, models: models ?? []
    }));
  }

  async saveProfiles(raw: unknown, setting?: unknown): Promise<MediaConfiguration> {
    const changes = mediaChanges.parse(raw);
    const selection = mediaDefaultChange.optional().parse(setting);
    return this.settings.update(state => {
      this.applyChanges(state.profiles, changes);
      if (selection?.target) state.defaults[selection.kind] = selection.target;
      else if (selection) delete state.defaults[selection.kind];
      for (const kind of ['image', 'video'] as const) {
        const target = state.defaults[kind];
        if (target && !state.profiles.some(item => item.kind === kind && item.provider === target.provider &&
            item.enabled && item.sealedKey && item.models?.includes(target.model) && !item.disabledModels?.includes(target.model))) {
          throw error('MODEL_NOT_ENABLED');
        }
      }
      return this.publicConfiguration(state);
    });
  }

  private applyChanges(profiles: z.infer<typeof profile>[], changes: z.infer<typeof mediaChanges>) {
    for (const change of changes) {
      const { kind, provider, enabled, key } = change;
      const existing = profiles.find(item => item.kind === kind && item.provider === provider);
      const sealedKey = key ? this.secrets.seal(key) : existing?.sealedKey;
      if (enabled && !sealedKey) throw error('API_KEY_REQUIRED');
      const name = change.name ?? existing?.name ?? provider;
      const vendor = change.vendor ?? existing?.vendor ?? provider;
      const models = [...new Set(change.models ?? existing?.models ?? [])];
      const disabledModels = (change.disabledModels ?? existing?.disabledModels ?? []).filter(id => models.includes(id));
      if (enabled && !models.some(id => !disabledModels.includes(id))) throw error('INVALID_PROVIDER_CONFIG');
      let catalog = this.catalogs.get(provider + ':' + kind);
      const replacingKey = provider === '火山方舟' && !!key;
      if (provider === '火山方舟') {
        const ark = this.arkCatalogs.get(kind);
        if (ark && sealedKey && ark.binding === createHash('sha256').update(key ?? this.secrets.open(sealedKey)).digest('hex'))
          catalog = ark.models;
      }
      const known = new Set(existing?.models);
      const manual = new Set(change.manualModels);
      if (models.some(id => !known.has(id) && !catalog?.has(id) && !(manual.has(id) && validManualModelId(provider, id))) ||
          (enabled && (!models.length || !name)))
        throw error('INVALID_PROVIDER_CONFIG');
      const imageOnlyModels = models.filter(id => catalog?.has(id) ? catalog.get(id)?.imageOnlyOutput : existing?.imageOnlyModels?.includes(id));
      const modelInputs = Object.fromEntries(models.flatMap(id => {
        const inputs = catalog?.has(id) ? catalog.get(id)?.inputs : replacingKey ? undefined : existing?.modelInputs?.[id];
        return inputs?.length ? [[id, inputs] as const] : [];
      }));
      const saved = { kind, provider, enabled, sealedKey, name, vendor, models, disabledModels, imageOnlyModels,
        modelInputs: Object.keys(modelInputs).length ? modelInputs : undefined };
      if (existing) Object.assign(existing, saved);
      else profiles.push(saved);
    }
  }

  async listApis() {
    const configuration = await this.configuration();
    return configuration.profiles.filter(profile => profile.enabled && profile.hasKey).flatMap(item => {
      const { kind, provider, name, models, disabledModels } = item;
      const target = mediaDefault(configuration, kind);
      return models.filter(id => !disabledModels?.includes(id)).map(model => ({
        kind, provider, model, default: target?.provider === provider && target.model === model,
        ...(name !== provider ? { name } : {})
      }));
    });
  }

  private receipt(task: Job) {
    const { requestId, provider, model, kind, path, reason } = task;
    const status = task.status === 'submitting' && !this.busy.has(requestId) ? 'submission_unknown' : task.status;
    return { requestId, provider, model, kind, status, path, reason };
  }

  async start(raw: StartMediaRequest) {
    const request = startMediaRequest.parse(raw);
    const { kind, requestId } = request;
    const settings = await this.settings.read();
    const target = mediaDefault(this.publicConfiguration(settings), kind);
    const reservation = await this.history.update(tasks => {
      const prior = tasks.find(task => task.requestId === requestId);
      if (prior) {
        const input = mediaRequest.parse({
          ...request, provider: request.provider ?? prior.provider, model: request.model ?? prior.model
        });
        if (input.model !== prior.model || (prior.fingerprint !== requestFingerprint(input) &&
            prior.fingerprint !== requestFingerprint({ ...input, model: undefined }))) {
          throw error('REQUEST_CONFLICT');
        }
        return { task: prior, created: false as const };
      }
      const provider = request.provider ?? target?.provider;
      if (!provider) throw error('NO_MATCHING_API');
      const config = settings.profiles.find(item => item.provider === provider && item.kind === kind);
      if (!config?.enabled || !config.sealedKey || !config.models?.length) throw error('PROFILE_DISABLED');
      const selected = config.models.filter(id => !config.disabledModels?.includes(id));
      const model = request.model ?? (target?.provider === provider ? target.model : selected[0]);
      if (!model || !selected.includes(model)) throw error('MODEL_NOT_ENABLED');
      const input = mediaRequest.parse({ ...request, provider, model });
      const fingerprint = requestFingerprint(input);
      const task: Job = { requestId, fingerprint, provider, kind, model, key: config.sealedKey, status: 'submitting' };
      tasks.push(task);
      return { task, input, created: true as const, imageOnly: config.imageOnlyModels?.includes(model) };
    });
    if (reservation.created) {
      this.busy.add(requestId);
      void this.submit(reservation.input, reservation.task, reservation.imageOnly).catch(() => undefined).finally(() => this.busy.delete(requestId));
    }
    return this.receipt(reservation.task);
  }

  private patch(id: string, changes: Partial<Job>) {
    return this.history.update(tasks => Object.assign(tasks.find(t => t.requestId === id)!, changes));
  }

  private async submit(input: MediaRequest, task: Job, imageOnly = false) {
    try {
      const result = await submitMedia({ ...input, model: task.model }, this.secrets.open(task.key!), imageOnly);
      if ('remote' in result) await this.patch(task.requestId, { remote: result.remote, status: 'pending' });
      else await this.patch(task.requestId, { output: this.secrets.seal(JSON.stringify(result.output)), status: 'downloading' });
    } catch (failure) {
      const reason = failure instanceof ModelGenerationError ? failure.code : 'SUBMISSION_UNKNOWN';
      await this.patch(task.requestId, { status: reason === 'SUBMISSION_UNKNOWN' ? 'submission_unknown' : 'failed', reason, key: undefined });
    }
  }

  async get(id: string) {
    const task = (await this.history.read()).find(t => t.requestId === id);
    if (!task) throw error('TASK_NOT_FOUND');
    if (this.busy.has(id) || !['pending', 'downloading'].includes(task.status)) return this.receipt(task);
    this.busy.add(id);
    try {
      const key = this.secrets.open(task.key!);
      const output = task.output ? JSON.parse(this.secrets.open(task.output)) : await pollMedia(task, key, task.remote!);
      if (!output) return this.receipt(task);
      const path = await saveMedia(this.folders[task.kind], task, output, key, task.remote);
      return this.receipt(await this.patch(id, { path, status: 'completed', output: undefined, key: undefined, reason: undefined }));
    } catch (failure) {
      const reason = failure instanceof ModelGenerationError ? failure.code : 'MEDIA_DELIVERY_UNAVAILABLE';
      if (['PROVIDER_TASK_FAILED', 'PROVIDER_TASK_NOT_FOUND', 'PROVIDER_INVALID_OUTPUT', 'FILE_TOO_LARGE'].includes(reason))
        return this.receipt(await this.patch(id, { status: 'failed', key: undefined, output: undefined, reason }));
      return { ...this.receipt(task), reason };
    } finally { this.busy.delete(id); }
  }
}
