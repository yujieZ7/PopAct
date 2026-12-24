import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaEndpoints, type MediaRequest } from '../shared/media-generation';
import { error, identifier, modelUrl, object, providerRequest, type Fields } from './provider-transport';
import sharp from 'sharp';
import { saveCloudMp4 } from './cloud-video-file';
import { fetchProviderResult } from './model-download-host';

type Selection = Pick<MediaRequest, 'provider' | 'kind'>;
export type RemoteMedia = { id: string; path: string };
export type MediaOutput = { url: string } | { inline: string };
type Submission = { remote: RemoteMedia } | { output: MediaOutput };

function first(value: unknown) { return Array.isArray(value) ? object(value[0]) : undefined; }
function remote(id: unknown, path: string): Submission {
  if (!identifier(id)) throw error('SUBMISSION_UNKNOWN');
  return { remote: { id, path } };
}

function openRouterVideoUrl(raw: unknown, id: string, content = false) {
  const url = new URL(modelUrl(raw));
  const allowed = ['https://openrouter.ai', 'https://eu.openrouter.ai', 'https://us.openrouter.ai'];
  if (!allowed.includes(url.origin) || url.pathname !== '/api/v1/videos/' + id + (content ? '/content' : ''))
    throw error('PROVIDER_INVALID_RESPONSE');
  return url;
}

export async function submitMedia(input: MediaRequest, apiKey: string, imageOnly = false): Promise<Submission> {
  const { kind, provider, prompt } = input;
  const endpoint = mediaEndpoints[provider];
  const model = input.model;
  if (!model) throw error('INVALID_PROVIDER_CONFIG');
  const config = { endpoint, apiKey };
  if (provider === 'Fal.ai') {
    const job = await providerRequest(config, '/' + model, 'submit', JSON.stringify({ prompt }), { auth: 'Key' });
    if (!identifier(job.request_id) || typeof job.response_url !== 'string') throw error('SUBMISSION_UNKNOWN');
    const url = new URL(job.response_url);
    if (url.origin !== endpoint || url.search || url.hash || !/^\/(?:[\w.-]+\/)+requests\/[\w-]+$/.test(url.pathname)
      || !url.pathname.endsWith('/requests/' + job.request_id)) throw error('SUBMISSION_UNKNOWN');
    return remote(job.request_id, url.pathname);
  }
  if (kind === 'video') {
    const ark = provider === '火山方舟';
    const path = ark ? '/contents/generations/tasks' : '/videos';
    const payload = ark ? { model, content: [{ type: 'text', text: prompt }] } : { model, prompt };
    const job = await providerRequest(config, path, 'submit', JSON.stringify(payload));
    if (!identifier(job.id)) throw error('SUBMISSION_UNKNOWN');
    return remote(job.id, ark ? path + '/' + job.id : openRouterVideoUrl(job.polling_url, job.id).href);
  }
  const options = { timeoutMs: 240000, maxResponseBytes: 32 * 1024 * 1024 };
  if (provider === '火山方舟') {
    const result = await providerRequest(config, '/images/generations', 'submit',
      JSON.stringify({ model, prompt, response_format: 'url' }), options);
    return { output: { url: modelUrl(first(result.data)?.url) } };
  }
  const result = await providerRequest(config, '/chat/completions', 'submit', JSON.stringify({
    model, modalities: imageOnly ? ['image'] : ['image', 'text'], messages: [{ role: 'user', content: prompt }]
  }), options);
  const images = object(first(result.choices)?.message)?.images;
  const inline = object(first(images)?.image_url)?.url;
  if (typeof inline !== 'string' || !inline.startsWith('data:image/')) throw error('PROVIDER_INVALID_OUTPUT');
  return { output: { inline } };
}

export async function pollMedia({ provider, kind }: Selection, apiKey: string, job: RemoteMedia): Promise<MediaOutput | undefined> {
  const config = { endpoint: mediaEndpoints[provider], apiKey };
  if (provider === 'Fal.ai') {
    const auth = { auth: 'Key' as const };
    const status = await providerRequest(config, job.path + '/status', 'poll', undefined, auth);
    if (status.request_id !== job.id) throw error('PROVIDER_INVALID_RESPONSE');
    if (status.status === 'IN_QUEUE' || status.status === 'IN_PROGRESS') return;
    if (status.status !== 'COMPLETED' || status.error || status.error_type) throw error('PROVIDER_TASK_FAILED');
    const data = await providerRequest(config, job.path, 'result', undefined, auth);
    return { url: modelUrl(kind === 'image' ? first(data.images)?.url : object(data.video)?.url) };
  }
  const polling = provider === 'OpenRouter' ? openRouterVideoUrl(job.path, job.id) : new URL(config.endpoint + job.path);
  const status: Fields = await providerRequest({ endpoint: polling.origin, apiKey }, polling.pathname + polling.search, 'poll');
  if (status.id !== job.id) throw error('PROVIDER_INVALID_RESPONSE');
  if (['queued', 'pending', 'running', 'processing', 'in_progress'].includes(String(status.status))) return;
  if (provider === '火山方舟' && status.status === 'succeeded') return { url: modelUrl(object(status.content)?.video_url) };
  if (provider === 'OpenRouter' && status.status === 'completed') {
    const firstUrl = Array.isArray(status.unsigned_urls) && status.unsigned_urls[0];
    return { url: openRouterVideoUrl(firstUrl, job.id, true).href };
  }
  throw error('PROVIDER_TASK_FAILED');
}

async function publicMediaResponse(address: string, signal: AbortSignal) {
  let url = new URL(modelUrl(address));
  for (let hop = 0; hop < 5; hop++) {
    if (url.port) throw error('PROVIDER_INVALID_OUTPUT');
    const response = await fetchProviderResult(url, signal);
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next) break;
    url = new URL(modelUrl(new URL(next, url).href));
  }
  throw error('DOWNLOAD_UNAVAILABLE');
}

async function imageBytes(output: MediaOutput, signal: AbortSignal) {
  if ('inline' in output) {
    const match = /^data:image\/(?:png|jpeg|webp);base64,([a-zA-Z0-9+/=]+)$/.exec(output.inline);
    if (!match) throw error('PROVIDER_INVALID_OUTPUT');
    return Buffer.from(match[1], 'base64');
  }
  const response = await publicMediaResponse(output.url, signal);
  const limit = 32 * 1024 * 1024;
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw error('DOWNLOAD_UNAVAILABLE');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw error('FILE_TOO_LARGE');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks, length);
}

export async function saveMedia(directory: string, request: { provider: Selection['provider']; kind: Selection['kind']; requestId: string }, output: MediaOutput, key: string, job?: RemoteMedia) {
  const signal = AbortSignal.timeout(120000);
  if (request.kind === 'video') {
    if (!('url' in output) || !job) throw error('PROVIDER_INVALID_OUTPUT');
    const path = join(directory, request.requestId + '.mp4');
    const requestVideo = () => request.provider === 'OpenRouter'
      ? fetch(openRouterVideoUrl(output.url, job.id, true), { headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal })
      : publicMediaResponse(output.url, signal);
    try {
      await saveCloudMp4(output.url, path, signal, requestVideo, 256 * 1024 * 1024);
    } catch (failure) {
      if (failure instanceof Error && failure.message === 'INVALID_VIDEO_MP4') throw error('PROVIDER_INVALID_OUTPUT');
      if (failure instanceof Error && failure.message === 'FILE_TOO_LARGE') throw error('FILE_TOO_LARGE');
      throw failure;
    }
    return path;
  }
  const bytes = await imageBytes(output, signal);
  const { format } = await sharp(bytes).metadata().catch(() => { throw error('PROVIDER_INVALID_OUTPUT'); });
  if (!['png', 'jpeg', 'webp'].includes(format)) throw error('PROVIDER_INVALID_OUTPUT');
  const extension = format === 'jpeg' ? 'jpg' : format;
  await mkdir(directory, { recursive: true });
  const path = join(directory, request.requestId + '.' + extension);
  try {
    await writeFile(path + '.part', bytes, { mode: 0o600, flush: true });
    await rename(path + '.part', path);
  } finally { await rm(path + '.part', { force: true }); }
  return path;
}
