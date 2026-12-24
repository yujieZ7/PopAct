import { declaredInputs, type ModelInputs } from '../shared/model-inputs';
import { z } from 'zod';
import { generationDefaults, type GatewayModel, type ModelInputSupport, type NativeGenerationProvider } from '../shared/generation-profiles';
import { mediaModelId } from '../shared/media-generation';
import { falReturnsModelMesh, wireModel } from './custom-model-provider';
import { error, object, providerRequest, responseText } from './provider-transport';

// These public catalogs describe the provider, including when the generation endpoint is a proxy.
// Generation credentials belong only to the configured endpoint.
export async function readCatalog(url: string | URL, signal: AbortSignal, limit = 2 * 1024 * 1024) {
  const response = await fetch(url.toString(), { signal, redirect: 'error', credentials: 'omit', cache: 'no-cache' });
  if (!response.ok) {
    await response.body?.cancel();
    throw error('PROVIDER_UNAVAILABLE');
  }
  const body = await responseText(response, limit);
  if (!body) throw error('PROVIDER_INVALID_RESPONSE');
  return body;
}

type InputMode = Exclude<ModelInputSupport, 'both'>;
type Entry = { id: string; input: ModelInputSupport; inputs?: GatewayModel['inputs'] };

// Only the model parameter lists supported IDs. Other sections also mention retired versions.
async function tripoModes(mode: InputMode, series: string, signal: AbortSignal) {
  const doc = await readCatalog('https://developers.tripo3d.ai/en/docs/generation-' + mode + '-to-model/' + series + '.md', signal);
  const section = doc.split(/^### +/m).find(part => part.split('\n', 1)[0].trim() === 'model');
  return Array.from((section ?? '').matchAll(/^- `([a-z\d][\w.-]*)`/gim), match => ({ id: match[1], mode }));
}

async function tripoCatalog(signal: AbortSignal): Promise<Entry[]> {
  const [doc, pages] = await Promise.all([
    readCatalog('https://developers.tripo3d.ai/en/docs/models-and-versions.md', signal),
    Promise.allSettled(['standard', 'p'].flatMap(series => [
      tripoModes('text', series, signal), tripoModes('image', series, signal)
    ]))
  ]);
  const modes = pages.flatMap(page => page.status === 'fulfilled' ? page.value : []);
  const section = doc.split(/^##\s+/m).find(part => part.split('\n', 1)[0].trim() === '3D Generation Models');
  return Array.from((section ?? '').matchAll(/^\|\s*`([a-z\d][\w.-]*)`\s*\|/gim), match => ({
    id: match[1], input: 'both', inputs: modes.filter(item => item.id === match[1]).map(item => item.mode)
  }));
}

const meshyRequest = z.object({ properties: z.object({ ai_model: z.object({
  enum: z.array(z.string().min(1).max(256))
}) }) });
const meshySpec = z.object({ components: z.object({ schemas: z.object({
  TextTo3DRequest: meshyRequest, ImageTo3DRequest: meshyRequest
}) }) });

async function meshyCatalog(signal: AbortSignal): Promise<Entry[]> {
  const doc = await readCatalog('https://docs.meshy.ai/openapi.json', signal);
  const { schemas } = meshySpec.parse(JSON.parse(doc)).components;
  return [
    ...schemas.TextTo3DRequest.properties.ai_model.enum.map(id => ({ id, input: 'text' as const })),
    ...schemas.ImageTo3DRequest.properties.ai_model.enum.map(id => ({ id, input: 'image' as const }))
  ];
}

function field(value: unknown, ...keys: string[]) {
  for (const key of keys) value = object(value)?.[key];
  return value;
}

// Some categories include editing and multiview endpoints. Match the submitted input and the output the adapter reads.
function falModelInputs(id: string, spec: unknown, mode: InputMode, outputKind: string, allowAlias = false) {
  const paths = object(field(spec, 'paths'));
  if (!paths) return false;
  // Some IDs are aliases. Use a unique documented submission path, never an arbitrary first path.
  const posts = Object.keys(paths).filter(path => field(paths[path], 'post', 'requestBody'));
  const route = posts.find(path => path === '/' + id || path === '/fal-ai/' + id) ?? (allowAlias && posts.length === 1 ? posts[0] : undefined);
  if (!route) return false;
  const schemas = object(field(spec, 'components', 'schemas'));
  function resolve(schema: unknown) {
    const ref = field(schema, '$ref');
    return typeof ref === 'string' && ref.startsWith('#/components/schemas/')
      ? schemas?.[ref.slice('#/components/schemas/'.length)] : schema;
  }
  const input = resolve(field(paths[route], 'post', 'requestBody', 'content', 'application/json', 'schema'));
  const key = mode === 'text' ? 'prompt' : 'image_url';
  const required = field(input, 'required') ?? [];
  if (!field(input, 'properties', key) || !Array.isArray(required) || required.some(name => name !== key)) return false;
  const output = resolve(field(paths[route + '/requests/{request_id}'], 'get', 'responses', '200', 'content', 'application/json', 'schema'));
  const props = object(field(output, 'properties'));
  if (outputKind !== '3d') {
    if (field(resolve(field(input, 'properties', key)), 'type') !== 'string') return false;
    const file = outputKind === 'image' ? field(resolve(props?.images), 'items') : props?.video;
    if (!field(resolve(file), 'properties', 'url')) return false;
  } else if (!(props?.model_glb || field(resolve(props?.model_urls), 'properties', 'glb') ||
      (falReturnsModelMesh(id) && props?.model_mesh))) return false;
  const fields = object(field(input, 'properties')) ?? {};
  return declaredInputs(Object.keys(fields).flatMap(name => {
    if (name === 'prompt') return ['text'];
    const match = /^(?:reference_|source_|start_|end_)?(image|video|audio)_urls?$/.exec(name);
    return match ? [match[1]] : [];
  }));
}

const falPage = z.object({ models: z.array(z.object({ endpoint_id: z.string(), openapi: z.unknown() })),
  has_more: z.boolean(), next_cursor: z.string().nullable() });

// Detail panels need the configured endpoints, which may be absent from the first catalog page.
// This lookup is descriptive only. It never adds selectable models or enables a new input mode.
export async function listFalModelInputs(kind: '3d' | 'image' | 'video', ids: string[]): Promise<ModelInputs> {
  z.enum(['3d', 'image', 'video']).parse(kind);
  z.array(mediaModelId).max(10).parse(ids);
  const targets = ids.map(id => {
    const modes: InputMode[] = kind === '3d' ? ['text', 'image'] : ['text'];
    const endpoints = modes.map(mode => wireModel({ model: id, provider: 'Fal.ai', protocol: 'native' }, mode));
    return { id, endpoints };
  });
  const endpoints = new Set(targets.flatMap(target => target.endpoints));
  if (!endpoints.size) return {};
  const url = new URL('https://api.fal.ai/v1/models');
  for (const endpoint of endpoints) url.searchParams.append('endpoint_id', endpoint);
  url.searchParams.set('limit', String(endpoints.size));
  url.searchParams.set('expand', 'openapi-3.0');
  const page = falPage.parse(JSON.parse(await readCatalog(url, AbortSignal.timeout(15000))));
  const specs = new Map(page.models.map(model => [model.endpoint_id, model.openapi]));
  const result: ModelInputs = Object.create(null);
  for (const { id, endpoints } of targets) {
    const inputs = declaredInputs(endpoints.flatMap((endpoint, index) =>
      falModelInputs(endpoint, specs.get(endpoint), index === 0 ? 'text' : 'image', kind, true) || []));
    if (inputs.length) result[id] = inputs;
  }
  return result;
}

export async function falCatalogPage(mode: InputMode, signal: AbortSignal, outputKind: '3d' | 'image' | 'video', cursor?: string) {
  const url = new URL('https://api.fal.ai/v1/models');
  url.search = new URLSearchParams({ category: mode + '-to-' + outputKind, status: 'active', limit: '10', expand: 'openapi-3.0' }).toString();
  if (cursor) url.searchParams.set('cursor', cursor);
  const page = falPage.parse(JSON.parse(await readCatalog(url, signal)));
  if (page.has_more && (!page.next_cursor || page.next_cursor === cursor)) throw error('PROVIDER_INVALID_RESPONSE');
  const models = page.models.flatMap(model => {
    const inputs = falModelInputs(model.endpoint_id, model.openapi, mode, outputKind);
    return inputs ? [{ id: model.endpoint_id, input: mode, inputs }] : [];
  });
  return { models, nextCursor: page.has_more ? page.next_cursor : null };
}

async function falCatalog(mode: InputMode, signal: AbortSignal): Promise<Entry[]> {
  const models: Entry[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await falCatalogPage(mode, signal, '3d', cursor);
    models.push(...page.models);
    if (!page.nextCursor) return models;
    cursor = page.nextCursor;
    if (cursors.has(cursor)) throw error('PROVIDER_INVALID_RESPONSE');
    cursors.add(cursor);
  }
}

export async function listNativeGenerationModels(provider: NativeGenerationProvider, apiKey?: string): Promise<GatewayModel[]> {
  const signal = AbortSignal.timeout(provider === 'Fal.ai' ? 60_000 : 20_000);
  let entries: Entry[];
  switch (provider) {
    case '火山方舟': {
      if (!apiKey) throw error('API_KEY_REQUIRED');
      const { endpoint, model } = generationDefaults[provider];
      const result = await providerRequest({ endpoint, apiKey }, '/models', 'list', undefined, { maxResponseBytes: 8 * 1024 * 1024 });
      if (!Array.isArray(result.data)) throw error('PROVIDER_INVALID_RESPONSE');
      // Only suggest the integrated 3D model when listed. Users can explicitly supply a compatible deployment ID.
      const entry = result.data.find(item => object(item)?.id === model);
      if (!entry) return [];
      const inputs = declaredInputs(object(entry.modalities)?.input_modalities);
      return [{ id: entry.id, output: '3d', input: 'image', ...(inputs.length ? { inputs } : {}) }];
    }
    case 'Tripo': entries = await tripoCatalog(signal); break;
    case 'Meshy': entries = await meshyCatalog(signal); break;
    case 'Fal.ai': entries = (await Promise.all([falCatalog('text', signal), falCatalog('image', signal)])).flat(); break;
    default: throw error('INVALID_PROVIDER_CONFIG');
  }
  if (!entries.length) throw error('PROVIDER_INVALID_RESPONSE');
  const models = new Map<string, GatewayModel>();
  for (const { id, input, inputs } of entries) {
    const previous = models.get(id);
    const modes = declaredInputs([...(previous?.inputs ?? []), ...(inputs ?? (provider === 'Meshy' ? [input] : []))]);
    models.set(id, { id, output: '3d', input: previous && previous.input !== input ? 'both' : input,
      ...(modes.length ? { inputs: modes } : {}) });
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}
