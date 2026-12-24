import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ModelGenerationError, waitForGeneration, type ModelGenerateInput, type ModelQuoteInput, type ModelPlacement,
  type ModelApiOption, type ModelGenerationRuntime, type ModelGenerationTask, type ModelStartOptions, type ModelStartResult, type QuoteRouting } from '../shared/model-generation';
import { generationProtocol, type GenerationProvider, type GenerationSource } from '../shared/generation-profiles';
import type { CustomModelGeneration } from './custom-model-generation';
import { providerIds, validateModelInput, validateModelMode, wireModel } from './custom-model-provider';
import type { GenerationProfiles } from './generation-profiles';
import type { DesktopModelLibrary } from './model-library';
import { GenerationJournal } from './generation-journal';

interface Adapter { id: string; profile: GenerationProvider; service: CustomModelGeneration }
interface PendingStart {
  fingerprint: string;
  result: Promise<ModelStartResult>;
  controller: AbortController;
  callers: number;
}

function inputIssue(source: GenerationSource, mode: ModelQuoteInput['mode'], prompt?: string, maxCredits?: number) {
  if (maxCredits !== undefined) return new ModelGenerationError('BUDGET_UNAVAILABLE', 'A provider-billed API cannot quote a price in credits.');
  if (!source.hasKey || !URL.canParse(source.endpoint)) return new ModelGenerationError('API_KEY_REQUIRED', 'Complete the enabled API configuration in PopAct.');
  if (source.inputSupport && source.inputSupport !== 'both' && source.inputSupport !== mode)
    return new ModelGenerationError('UNSUPPORTED_INPUT_MODE', 'This model does not accept the requested input.');
  const route = { ...source, protocol: generationProtocol(source.endpoint, source.provider) };
  try {
    if (prompt === undefined) validateModelMode(route, mode);
    else validateModelInput(route, mode, prompt);
  } catch (error) {
    if (error instanceof ModelGenerationError) return error;
    throw error;
  }
}

function matches(source: GenerationSource, mode: ModelQuoteInput['mode'], target?: QuoteRouting['target']) {
  if (!target) return true;
  if (target.profileId && target.profileId !== source.profileId) return false;
  if (target.provider && target.provider !== providerIds[source.provider]) {
    if (target.provider !== 'custom' || !URL.canParse(source.endpoint) || generationProtocol(source.endpoint, source.provider) !== 'responses') return false;
  }
  if (!target.model || target.model === source.model) return true;
  return URL.canParse(source.endpoint) && target.model === wireModel({
    ...source, protocol: generationProtocol(source.endpoint, source.provider)
  }, mode);
}
const routing = z.object({ version: z.literal(1), intents: z.array(z.object({
  requestId: z.string(), provider: z.string(), quoteId: z.string().optional(),
  fingerprint: z.string().optional(), targetProjectId: z.string().optional(), site: z.string().optional()
})) });
export function openGenerationRoutes(directory: string) {
  return new GenerationJournal<z.infer<typeof routing>>(join(directory, 'request-providers.json'),
    raw => routing.parse(raw), () => ({ version: 1, intents: [] }));
}

export class ModelGenerationService implements ModelGenerationRuntime {
  private readonly journal: GenerationJournal<z.infer<typeof routing>>;
  private readonly submitting = new Map<string, { quoteId: string; target?: string; result: Promise<ModelGenerationTask> }>();
  private readonly starting = new Map<string, PendingStart>();

  constructor(routes: string | ReturnType<typeof openGenerationRoutes>, private readonly profiles: Pick<GenerationProfiles, 'candidates'>,
    private readonly library: Pick<DesktopModelLibrary, 'listAssets'>,
    private readonly adapters: readonly Adapter[]) {
    this.journal = typeof routes === 'string' ? openGenerationRoutes(routes) : routes;
  }

  private owner(id: string, kind: 'quote' | 'task') {
    const adapter = this.adapters.find(a => id.startsWith(a.id + (kind === 'quote' ? '-q-' : '-t-')));
    if (adapter) return adapter;
    throw new ModelGenerationError(kind === 'task' ? 'TASK_NOT_FOUND' : 'QUOTE_EXPIRED', 'Unknown 3D generation reference.');
  }

  listAssets() { return this.library.listAssets(); }

  async listApis(): Promise<ModelApiOption[]> {
    const options: ModelApiOption[] = [];
    const candidates = await this.profiles.candidates();
    for (const source of candidates) {
      const selection = source === candidates[0] ? { default: true } : {};
      const modes = (['text', 'image'] as const).filter(mode => !inputIssue(source, mode));
      if (modes.length) options.push({ ...selection, profileId: source.profileId, name: source.profileName, provider: providerIds[source.provider],
        model: source.model, modes, billing: 'provider' });
    }
    return options;
  }

  async quote(input: ModelQuoteInput, routing: QuoteRouting = {}, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { target, skill, maxCredits } = routing;
    if (skill?.modes && !skill.modes.includes(input.mode))
      throw new ModelGenerationError('UNSUPPORTED_INPUT_MODE', 'This skill does not support the requested input mode.');
    let sources: GenerationSource[];
    try { sources = await this.profiles.candidates(); }
    catch { throw new ModelGenerationError('GENERATION_SETTINGS_UNAVAILABLE', 'Open the 3D generation settings and verify the configurations.'); }
    if (input.mode === 'image' && input.expectedProvider) {
      const provider = input.expectedProvider;
      sources = sources.filter(source => providerIds[source.provider] === provider);
      if (!sources.length) throw new ModelGenerationError('PROFILE_CHANGED', 'Enable the requested provider in PopAct before choosing an image.');
    }
    if (input.mode === 'image' && input.imageRef) {
      const owner = this.adapters.find(a => input.imageRef!.startsWith(a.id + '-q-'));
      const binding = await owner?.service.imageBinding(input.imageRef);
      if (binding) sources = sources.filter(s => s.profileId === binding.profileId &&
        s.provider === binding.provider && s.revision === binding.revision && s.model === binding.model);
      if (!binding || !sources.length) throw new ModelGenerationError('INVALID_IMAGE_REFERENCE', 'Choose an image for an enabled configuration.');
    }
    sources = sources.filter(s => matches(s, input.mode, target));
    if (!sources.length) throw new ModelGenerationError('NO_MATCHING_API', 'No enabled 3D API matches the request. Check PopAct API settings.');
    const source = sources[0];
    signal?.throwIfAborted();
    const issue = inputIssue(source, input.mode, input.mode === 'text' ? input.prompt : undefined, maxCredits);
    if (issue) throw new ModelGenerationError(issue.code, issue.message + ' Ask the user before changing the model or provider.', issue.details);
    const adapter = this.adapters.find(item => item.profile === source.provider);
    if (!adapter) throw new ModelGenerationError('UNSUPPORTED_PROVIDER', 'No adapter is installed for this configuration.');
    return adapter.service.quote(input, source);
  }

  async start(input: ModelQuoteInput, options: ModelStartOptions, readSkill: () => Promise<QuoteRouting['skill']>,
    signal?: AbortSignal): Promise<ModelStartResult> {
    signal?.throwIfAborted();
    const { requestId, targetProjectId, target, skill, maxCredits } = options;
    const hash = createHash('sha256').update(JSON.stringify([input.mode, input.mode === 'text' ? input.prompt : input.imageRef,
      targetProjectId, target?.profileId, target?.provider, target?.model, skill?.name, skill?.source ?? 'local', maxCredits]));
    if (input.mode === 'image') {
      const { expectedProvider, imageRecipe, imageAttachment, imageLink } = input;
      // Keep the former multiple-image slot in fingerprints of existing third-party requests.
      if (expectedProvider || imageRecipe || imageAttachment || imageLink)
        hash.update(JSON.stringify([expectedProvider, imageRecipe, imageAttachment, undefined, imageLink]));
    }
    const fingerprint = hash.digest('hex');
    let pending = this.starting.get(requestId);
    if (pending?.controller.signal.aborted) {
      await waitForGeneration(pending.result.catch(() => undefined), signal);
      return this.start(input, options, readSkill, signal);
    }
    if (pending) {
      if (pending.fingerprint !== fingerprint) throw this.conflict();
    } else {
      const controller = new AbortController();
      const result = this.startOrResume(input, options, fingerprint, readSkill, controller.signal);
      pending = { fingerprint, result, controller, callers: 0 };
      this.starting.set(requestId, pending);
      const clear = () => { this.starting.delete(requestId); };
      void result.then(clear, clear);
    }
    pending.callers++;
    try {
      return await waitForGeneration(pending.result, signal);
    } finally {
      if (--pending.callers === 0) pending.controller.abort();
    }
  }

  private async startOrResume(input: ModelQuoteInput, options: ModelStartOptions, fingerprint: string,
    readSkill: () => Promise<QuoteRouting['skill']>, signal: AbortSignal): Promise<ModelStartResult> {
    const { requestId, targetProjectId, target, maxCredits } = options;
    const previous = (await this.journal.read()).intents.find(i => i.requestId === requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint || !previous.quoteId) throw this.conflict();
      return { status: 'submitted', task: await this.generate({ requestId, targetProjectId, quoteId: previous.quoteId }) };
    }
    const quote = await this.quote(input, { target, maxCredits, skill: await readSkill() }, signal);
    // Bind the request before the first billable POST. A restart can replay the same provider task.
    await this.journal.update(state => {
      signal.throwIfAborted();
      if (state.intents.some(i => i.requestId === requestId)) throw this.conflict();
      state.intents.push({ requestId, quoteId: quote.quoteId, provider: quote.provider, fingerprint, targetProjectId });
    });
    return { status: 'submitted', task: await this.generate({ requestId, targetProjectId, quoteId: quote.quoteId }) };
  }

  async generate(input: ModelGenerateInput) {
    const current = this.submitting.get(input.requestId);
    if (current) {
      if (current.quoteId !== input.quoteId || current.target !== input.targetProjectId) throw this.conflict();
      return current.result;
    }
    const result = this.submit(input);
    this.submitting.set(input.requestId, { quoteId: input.quoteId, target: input.targetProjectId, result });
    try { return await result; }
    finally { this.submitting.delete(input.requestId); }
  }

  private async submit(input: ModelGenerateInput) {
    const provider = this.owner(input.quoteId, 'quote');
    const previous = (await this.journal.read()).intents.find(i => i.requestId === input.requestId);
    const conflicts = (intent: NonNullable<typeof previous>) => intent.provider !== provider.id ||
      intent.quoteId !== undefined && intent.quoteId !== input.quoteId ||
      intent.fingerprint !== undefined && intent.targetProjectId !== input.targetProjectId;
    if (previous && conflicts(previous)) throw this.conflict();
    if (!previous) {
      await this.journal.update(state => {
        const concurrent = state.intents.find(i => i.requestId === input.requestId);
        if (concurrent && conflicts(concurrent)) throw this.conflict();
        if (!concurrent) state.intents.push({ requestId: input.requestId, provider: provider.id, quoteId: input.quoteId });
      });
    }
    return provider.service.generate(input);
  }

  get(input: { taskId: string; refreshFailure?: boolean }) { return this.owner(input.taskId, 'task').service.get(input); }
  retryDownload(input: { taskId: string }) {
    return this.owner(input.taskId, 'task').service.retryDownload(input);
  }
  bindPlacement(input: ModelPlacement) { return this.owner(input.taskId, 'task').service.bindPlacement(input); }

  private conflict() {
    return new ModelGenerationError('REQUEST_CONFLICT', 'This request ID already belongs to a different generation intent.');
  }
}
