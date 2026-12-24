require('./fixtures/deployment-hosts.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { submitModel, pollModel, refineMeshy, wireModel } = require('../dist/node/desktop/custom-model-provider');
const { generationDefaults, generationProtocol, normalizeGenerationEndpoint } = require('../dist/node/shared/generation-profiles');

const mesh = { ...generationDefaults.Meshy, provider: 'Meshy', protocol: 'native', apiKey: 'mesh-key' };
const fal = { ...generationDefaults['Fal.ai'], provider: 'Fal.ai', protocol: 'native', apiKey: 'fal-key' };
const image = { mode: 'image', mime: 'image/png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) };
const imageUrl = 'data:image/png;base64,' + image.bytes.toString('base64');
const text = { mode: 'text', prompt: 'basketball' };
const glb = 'https://assets.meshy.ai/models/ball.glb';

function exchanges(t, steps, authorization) {
  let next = 0;
  const errors = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const step = steps[next++];
    try {
      assert.equal(url, step.url);
      assert.equal(options.headers.Authorization, authorization);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.method, step.body ? 'POST' : 'GET');
      assert.deepEqual(options.body && JSON.parse(options.body), step.body);
    } catch (error) { errors.push(error); throw error; }
    return Response.json(step.reply);
  });
  t.after(() => { if (errors.length) throw errors[0]; assert.equal(next, steps.length); });
}

test('designer image recipes retain texture quality and PBR on native routes', async t => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen.push(JSON.parse(options.body));
    return Response.json(String(url).endsWith('/generation/image-to-model')
      ? { code: 0, data: { task_id: 'sculpt' } } : { result: 'chair' });
  });
  await submitModel({ ...generationDefaults.Tripo, provider: 'Tripo', protocol: 'native', apiKey: 'fixture' },
    { mode: 'image', mime: 'image/png', fileToken: 'fixture-input' },
    { provider: 'tripo', enablePbr: true, textureQuality: 'detailed', geometryQuality: 'detailed' });
  await submitModel(mesh, image, { provider: 'meshy', enablePbr: true, textureModel: 'meshy-7' });
  assert.equal(seen[0].pbr, true);
  assert.equal(seen[0].texture, true);
  assert.equal(seen[0].geometry_quality, 'detailed');
  assert.equal(seen[0].texture_quality, 'detailed');
  assert.equal(seen[1].enable_pbr, true);
  assert.equal(seen[1].texture_model, 'meshy-7');
});

test('Meshy direct uses v2 preview/refine and v1 image tasks on the original host', async t => {
  const textUrl = mesh.endpoint + '/v2/text-to-3d';
  const imageApi = mesh.endpoint + '/v1/image-to-3d';
  exchanges(t, [
    { url: textUrl, body: { mode: 'preview', prompt: text.prompt, ai_model: mesh.model, target_formats: ['glb'] }, reply: { result: 'preview' } },
    { url: textUrl, body: { mode: 'refine', preview_task_id: 'preview', target_formats: ['glb'] }, reply: { result: 'refined' } },
    { url: textUrl + '/refined', reply: { id: 'refined', status: 'SUCCEEDED', model_urls: { glb } } },
    { url: imageApi, body: { image_url: imageUrl, should_texture: true, ai_model: mesh.model, target_formats: ['glb'] }, reply: { result: 'image-task' } },
    { url: imageApi + '/image-task', reply: { id: 'image-task', status: 'FAILED' } }
  ], 'Bearer mesh-key');
  const preview = await submitModel(mesh, text);
  const refined = await refineMeshy(mesh, preview.upstreamId);
  assert.equal((await pollModel(mesh, 'text', refined)).downloadUrl, glb);
  assert.equal((await pollModel(mesh, 'image', await submitModel(mesh, image))).state, 'failed');
});

test('fal Queue uses Key auth, the exact per-mode endpoint and the returned canonical result path', async t => {
  const resultUrl = fal.endpoint + '/fal-ai/meshy/requests/job';
  for (const mode of ['text', 'image']) assert.equal(wireModel(fal, mode), 'meshy/v7.1/' + mode + '-to-3d');
  exchanges(t, [
    { url: fal.endpoint + '/meshy/v7.1/image-to-3d', body: { image_url: imageUrl },
      reply: { request_id: 'job', response_url: resultUrl, status_url: resultUrl + '/status' } },
    { url: resultUrl + '/status', reply: { request_id: 'job', status: 'IN_QUEUE' } },
    { url: resultUrl + '/status', reply: { request_id: 'job', status: 'COMPLETED' } },
    { url: resultUrl, reply: { model_glb: { url: glb } } }
  ], 'Key fal-key');
  const task = await submitModel(fal, image);
  assert.equal((await pollModel(fal, 'image', task)).state, 'pending');
  assert.equal((await pollModel(fal, 'image', task)).downloadUrl, glb);
});

test('fal never uses the configured key on another origin or replays a lost submit', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    request_id: 'job', response_url: 'https://other.example/meshy/app/requests/job' }));
  await assert.rejects(submitModel(fal, text), { code: 'SUBMISSION_UNKNOWN' });
  assert.equal(fetch.mock.callCount(), 1);
});

for (const config of [mesh, fal]) {
  test(config.provider + ' via OneAPI uses Bearer Responses and the preview response ID for refine', async t => {
    const endpoint = 'https://gateway.example.invalid/v1';
    const route = { ...config, endpoint, protocol: generationProtocol(endpoint) };
    const url = endpoint + '/responses';
    assert.equal(generationProtocol(config.endpoint), 'native');
    assert.equal(normalizeGenerationEndpoint('https://gateway.example.invalid', config.provider), endpoint);
    const model = 'meshy-7.1';
    const input = [{ role: 'user', type: 'message', content: [{ type: 'input_text', text: text.prompt }] }];
    exchanges(t, [
      { url, body: { model, background: true, input, tools: [{ type: '3d_generation', mode: 'preview', output_format: 'GLB' }] },
        reply: { id: 'resp_preview' } },
      { url, body: { model, background: true, input: [], tools: [{ type: '3d_generation', mode: 'refine', input_task_id: 'resp_preview', output_format: 'GLB' }] },
        reply: { id: 'resp_refined' } },
      { url: url + '/resp_refined', reply: { id: 'resp_refined', status: 'completed', output: [
        { type: '3d_generation_call', content: [{ type: 'GLB', url: glb }] }] } }
    ], 'Bearer ' + config.apiKey);
    const preview = await submitModel(route, text);
    const final = await refineMeshy(route, preview.upstreamId);
    assert.equal((await pollModel(route, 'text', final)).downloadUrl, glb);
  });
}

test('OneAPI polls the response itself and only accepts a GLB from a generation call', async t => {
  const gateway = { ...fal, provider: 'Tripo', protocol: 'responses', endpoint: 'https://gateway.example.invalid/v1' };
  let reply = { id: 'resp_1', status: 'queued' };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://gateway.example.invalid/v1/responses/resp_1');
    assert.equal(options.method, 'GET');
    return Response.json(reply);
  });
  assert.equal((await pollModel(gateway, 'text', { upstreamId: 'resp_1' })).state, 'pending');
  reply.status = 'in_progress';
  assert.equal((await pollModel(gateway, 'text', { upstreamId: 'resp_1' })).state, 'running');
  reply.status = 'failed';
  assert.equal((await pollModel(gateway, 'text', { upstreamId: 'resp_1' })).state, 'failed');
  reply.output = [{ error: { code: 'insufficient_quota', message: 'See https://example.invalid/private?sig=fixture' } }];
  assert.deepEqual(await pollModel(gateway, 'text', { upstreamId: 'resp_1' }), { state: 'failed', errorCode: 'PROVIDER_INSUFFICIENT_CREDIT' });
  reply.output = [];
  reply.error = { code: 'server_error', message: 'upstream: ' + JSON.stringify({
    error_code: 1001, error_message: 'Failed to fetch or upload input image',
    input: { resource_url: 'https://example.invalid/input.json?sig=private' }
  }) };
  assert.deepEqual(await pollModel(gateway, 'text', { upstreamId: 'resp_1' }), { state: 'failed', errorCode: 'PROVIDER_IMAGE_UNAVAILABLE' });
  reply = { id: 'resp_other', status: 'completed' };
  await assert.rejects(pollModel(gateway, 'text', { upstreamId: 'resp_1' }), { code: 'PROVIDER_INVALID_RESPONSE' });
  reply = { id: 'resp_1', status: 'completed', output: [
    { type: 'message', content: [{ type: 'GLB', url: 'https://unused.example/model.glb' }] },
    { type: '3d_generation_call', content: [{ type: 'ZIP', url: 'https://unused.example/model.zip' }] }] };
  await assert.rejects(pollModel(gateway, 'text', { upstreamId: 'resp_1' }), { code: 'PROVIDER_INVALID_OUTPUT' });
});

test('Ark rejects unsupported inputs before submitting and maps queued, running and terminal tasks', async t => {
  const config = { ...generationDefaults['火山方舟'], provider: '火山方舟', protocol: 'native', apiKey: 'fixture' };
  const path = config.endpoint + '/contents/generations/tasks/cgt-1';
  const statuses = ['queued', 'running', 'cancelled', 'failed'];
  exchanges(t, statuses.map(status => ({ url: path, reply: { id: 'cgt-1', status } })), 'Bearer fixture');
  await assert.rejects(submitModel(config, text), { code: 'UNSUPPORTED_INPUT_MODE' });
  await assert.rejects(submitModel(config, image), { code: 'INVALID_IMAGE' });
  const bytes = await require('sharp')({ create: { width: 300, height: 800, channels: 3, background: 'black' } }).png().toBuffer();
  await assert.rejects(submitModel(config, { ...image, bytes }), { code: 'INVALID_IMAGE' });
  for (const state of ['pending', 'running', 'failed', 'failed']) {
    assert.equal((await pollModel(config, 'image', { upstreamId: 'cgt-1' })).state, state);
  }
});

test('Ark 3D submits a manually entered deployment ID using the existing image protocol', async t => {
  const config = { ...generationDefaults['火山方舟'], provider: '火山方舟', protocol: 'native', apiKey: 'fixture', model: 'ep-custom-01' };
  const bytes = await require('sharp')({ create: { width: 320, height: 320, channels: 3, background: 'black' } }).png().toBuffer();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'cgt-test' }));
  await assert.rejects(submitModel(config, text), { code: 'UNSUPPORTED_INPUT_MODE' });
  await assert.rejects(submitModel({ ...config, model: 'invalid id' }, { ...image, bytes }), { code: 'INVALID_PROVIDER_CONFIG' });
  await submitModel(config, { ...image, bytes });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, config.endpoint + '/contents/generations/tasks');
  assert.equal(JSON.parse(options.body).model, config.model);
});
