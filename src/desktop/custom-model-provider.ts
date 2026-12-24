import { validManualModelId } from '../shared/media-generation';
import { falEndpointMode, generationProtocol, type GenerationProvider } from '../shared/generation-profiles';
import type { ImageRecipe } from '../shared/model-generation';
import { pollArk, submitArk } from './ark-provider';
import { error, identifier, modelUrl, object, providerRequest, type ProviderConfig, type RemoteModelStatus } from './provider-transport';
import { pollResponse, submitResponse } from './model-responses';
import { imageDataUrl, type ModelMode } from './model-source';
import { pollTripoTask, submitTripoTask, tripoModel, TRIPO_MAX_PROMPT_LENGTH, type TripoInput } from './tripo-provider';

export { providerIds } from '../shared/generation-profiles';
type Protocol = ReturnType<typeof generationProtocol>;
type Route = { provider: GenerationProvider; protocol: Protocol; model: string };
type Config = ProviderConfig & Route;
export type RemoteTask = { upstreamId: string; resultPath?: string; busId?: string };
const falMeshyFamily = /^(?:fal-ai\/)?meshy\/v([\d.]+)(?:\/(text-to-3d|image-to-3d))?$/;

// These fal models expose the GLB as model_mesh rather than model_glb.
export function falReturnsModelMesh(model: string) {
  return model === 'fal-ai/trellis' || model.startsWith('tripo3d/');
}

export function wireModel(route: Route, mode: ModelMode) {
  if (route.provider === 'Tripo') return tripoModel(route.model, route.protocol);
  if (route.provider !== 'Fal.ai') return route.model;
  const family = falMeshyFamily.exec(route.model);
  if (route.protocol === 'responses') return family ? 'meshy-' + family[1] : route.model;
  // A model family can serve both input modes. An explicit fal endpoint stays exact.
  return family && !family[2] ? route.model + '/' + mode + '-to-3d' : route.model;
}

export function usesMeshyPreview(route: Route, mode: ModelMode) {
  return mode === 'text' && (route.provider === 'Meshy' ||
    route.protocol === 'responses' && route.provider !== 'Tripo' && /^meshy-/.test(wireModel(route, mode)));
}

export function validateModelMode(route: Route, mode: ModelMode) {
  const model = wireModel(route, mode);
  if (route.provider === 'Tripo' && (!model || model.length > 256)) throw error('INVALID_PROVIDER_CONFIG');
  if (route.provider === '火山方舟') {
    if (mode !== 'image') throw error('UNSUPPORTED_INPUT_MODE');
    if (route.protocol !== 'native' || !validManualModelId(route.provider, model)) throw error('INVALID_PROVIDER_CONFIG');
  }
  if (route.provider === 'Fal.ai' && route.protocol === 'native') {
    if (!validManualModelId(route.provider, model)) throw error('INVALID_PROVIDER_CONFIG');
    const explicit = falEndpointMode(model);
    if (explicit && explicit !== mode) throw error('UNSUPPORTED_INPUT_MODE');
  }
}

export function validateModelInput(route: Route, mode: ModelMode, prompt?: string) {
  validateModelMode(route, mode);
  const model = wireModel(route, mode);
  let limit = 4000;
  if (route.provider === 'Tripo') limit = TRIPO_MAX_PROMPT_LENGTH;
  else if (usesMeshyPreview(route, mode)) limit = 800;
  else if (route.provider === 'Fal.ai' && falMeshyFamily.test(model)) limit = 600;
  if (mode === 'text' && (!prompt?.trim() || Array.from(prompt.trim()).length > limit)) throw error('INVALID_INPUT');
}

function meshyPath(mode: ModelMode) { return mode === 'text' ? '/v2/text-to-3d' : '/v1/image-to-3d'; }

async function postMeshy(config: Config, mode: ModelMode, payload: object): Promise<RemoteTask> {
  const data = await providerRequest(config, meshyPath(mode), 'submit', JSON.stringify(payload));
  if (!identifier(data.result)) throw error('SUBMISSION_UNKNOWN');
  return { upstreamId: data.result };
}

export async function refineMeshy(config: Config, previewId: string): Promise<RemoteTask> {
  if (!identifier(previewId)) throw error('INVALID_INPUT');
  if (config.protocol === 'responses') {
    return submitResponse({ ...config, model: wireModel(config, 'text') }, null,
      { mode: 'refine', input_task_id: previewId, output_format: 'GLB' });
  }
  return postMeshy(config, 'text', { mode: 'refine', preview_task_id: previewId, target_formats: ['glb'] });
}

// fal may canonicalize a model alias. Persist its returned queue path, bound to the configured API and request ID.
function falResultPath(config: Config, address: unknown, id: string) {
  if (typeof address !== 'string') throw error('SUBMISSION_UNKNOWN');
  let url: URL;
  try { url = new URL(address); } catch { throw error('SUBMISSION_UNKNOWN'); }
  const base = new URL(config.endpoint);
  const prefix = base.pathname.replace(/\/$/, '') + '/';
  if (url.origin !== base.origin || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(prefix))
    throw error('SUBMISSION_UNKNOWN');
  const path = url.pathname.slice(prefix.length);
  if (!/^(?:[a-z\d][\w.-]*\/)+requests\/[\w-]+$/i.test(path) || !path.endsWith('/requests/' + id)) throw error('SUBMISSION_UNKNOWN');
  return '/' + path;
}

export async function submitModel(config: Config, input: TripoInput, recipe?: ImageRecipe): Promise<RemoteTask> {
  if (config.provider === 'Tripo') return { upstreamId: await submitTripoTask(config, input, recipe?.provider === 'tripo' ? recipe : undefined) };
  if ('fileToken' in input || 'imageUrl' in input) throw error('INVALID_IMAGE_REFERENCE');
  const mode = input.mode;
  validateModelInput(config, mode, input.mode === 'text' ? input.prompt : undefined);
  const model = wireModel(config, mode);
  if (config.provider === '火山方舟' && input.mode === 'image') return submitArk(config, input);
  const texture = recipe?.provider === 'meshy' ? { texture_model: recipe.textureModel, enable_pbr: recipe.enablePbr } : {};
  const source = input.mode === 'text' ? input.prompt.trim() : imageDataUrl(input);
  if (config.protocol === 'responses') {
    const content = mode === 'text' ? { type: 'input_text' as const, text: source } : { type: 'input_image' as const, image_url: source };
    const meshy = config.provider === 'Meshy' || model.startsWith('meshy-');
    const tool = meshy ? { ...(mode === 'text' ? { mode: 'preview' } : {}), output_format: 'GLB', ...texture } : {};
    return submitResponse({ ...config, model }, content, tool);
  }
  if (config.provider === 'Meshy') {
    const payload = mode === 'text' ? { mode: 'preview', prompt: source } : { image_url: source, should_texture: true, ...texture };
    const topology = /^meshy-t2(?:\.5)?$/.test(model) ? { model_type: 'smart-topology' } : {};
    return postMeshy(config, mode, { ...payload, ...topology, ai_model: model, target_formats: ['glb'] });
  }
  const data = await providerRequest(config, '/' + model, 'submit',
    JSON.stringify(mode === 'text' ? { prompt: source } : { image_url: source }), { auth: 'Key' });
  if (!identifier(data.request_id)) throw error('SUBMISSION_UNKNOWN');
  return { upstreamId: data.request_id, resultPath: falResultPath(config, data.response_url, data.request_id) };
}

export async function pollModel(config: Config, mode: ModelMode, task: RemoteTask): Promise<RemoteModelStatus> {
  const id = task.upstreamId;
  if (!identifier(id)) throw error('INVALID_INPUT');
  if (config.provider === '火山方舟') return pollArk(config, id);
  if (config.provider === 'Tripo') return pollTripoTask(config, id);
  if (config.protocol === 'responses') return pollResponse(config, id);
  if (config.provider === 'Meshy') {
    const data = await providerRequest(config, meshyPath(mode) + '/' + id, 'poll');
    if (data.id !== id) throw error('PROVIDER_INVALID_RESPONSE');
    const progress = typeof data.progress === 'number' ? data.progress : undefined;
    switch (data.status) {
      case 'PENDING': return { state: 'pending', progress };
      case 'IN_PROGRESS': return { state: 'running', progress };
      case 'SUCCEEDED': return { state: 'succeeded', downloadUrl: modelUrl(object(data.model_urls)?.glb), progress: 100 };
      case 'FAILED': case 'CANCELED': case 'CANCELLED': return { state: 'failed', errorCode: 'PROVIDER_TASK_FAILED' };
      default: throw error('PROVIDER_STATUS_UNKNOWN');
    }
  }
  const path = task.resultPath;
  if (!path || falResultPath(config, config.endpoint + path, id) !== path) throw error('PROVIDER_INVALID_RESPONSE');
  const status = await providerRequest(config, path + '/status', 'poll', undefined, { auth: 'Key' });
  if (status.request_id !== id) throw error('PROVIDER_INVALID_RESPONSE');
  switch (status.status) {
    case 'IN_QUEUE': return { state: 'pending' };
    case 'IN_PROGRESS': return { state: 'running' };
    case 'COMPLETED': {
      if (status.error || status.error_type) return { state: 'failed', errorCode: 'PROVIDER_TASK_FAILED' };
      const result = await providerRequest(config, path, 'result', undefined, { auth: 'Key' });
      const glb = result.model_glb ?? object(result.model_urls)?.glb ?? (falReturnsModelMesh(config.model) ? result.model_mesh : undefined);
      return { state: 'succeeded', downloadUrl: modelUrl(typeof glb === 'string' ? glb : object(glb)?.url), progress: 100 };
    }
    default: throw error('PROVIDER_STATUS_UNKNOWN');
  }
}
