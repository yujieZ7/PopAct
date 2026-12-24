require('./fixtures/deployment-hosts.cjs');
const assert = require('node:assert/strict');
const { createTriangleGlb } = require('./fixtures/triangle-glb.cjs');
const { createHash, randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { GenerationProfiles } = require('../dist/node/desktop/generation-profiles');
const { ModelGenerationService } = require('../dist/node/desktop/model-generation');
const { providerIds } = require('../dist/node/desktop/custom-model-provider');
const { CustomModelGeneration } = require('../dist/node/desktop/custom-model-generation');

async function setup(t, profile = {}, secrets) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-multi-provider-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = { kind: 'custom', profileId: 'my-tripo', profileName: 'Personal', revision: 2, provider: 'Tripo',
    endpoint: 'https://tripo-proxy.example/v1/responses', model: 'configured-model', hasKey: true, ...profile };
  let enabled = [original];
  const versions = [original];
  const profiles = {
    candidates: async () => enabled,
    isEnabled: async id => enabled.some(s => s.profileId === id),
    credentials: async (id, revision, model) => {
      const saved = versions.find(p => p.profileId === id && p.revision === revision);
      assert.ok(saved);
      return { ...saved, model, apiKey: saved.apiKey ?? 'test-key' };
    }
  };
  const assets = new Map();
  const library = {
    exists: async id => assets.has(id),
    importAsset: async (id, name, bytes, generation) => { assets.set(id, { name, bytes, generation }); },
    listAssets: async () => [...assets.keys()].map(localAssetId => ({ localAssetId, type: 'glb', name: 'lamp' }))
  };
  function reopen(profileStore = profiles) {
    const adapters = Object.entries(providerIds).map(([profile, id]) => ({ id, profile,
      service: new CustomModelGeneration(join(dir, id), profileStore, library, undefined, async () => 'intended-project', profile, undefined, secrets) }));
    return new ModelGenerationService(dir, profileStore, library, adapters);
  }
  return { dir, original, assets, library, reopen, select: (...next) => {
    enabled = next;
    versions.push(...next.filter(p => p.kind === 'custom'));
  } };
}

test('gateway text uses the pinned Tripo profile, restores one GLB and places it with the original API key', async t => {
  const fixture = await setup(t);
  const service = fixture.reopen();
  const glb = await createTriangleGlb();
  const api = new URL(fixture.original.endpoint);
  let submissions = 0;
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, api.origin);
    if (url.pathname === '/triangle.glb') {
      assert.equal(options.headers.Authorization, undefined);
      downloads++;
      return new Response(glb);
    }
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    if (url.pathname === '/v1/responses') {
      const body = JSON.parse(options.body);
      assert.equal(body.model, fixture.original.model);
      assert.deepEqual(body.input[0].content, [{ type: 'input_text', text: 'bronze lamp' }]);
      submissions++;
      fixture.select();
      return Response.json({ id: 'upstream-lamp' });
    }
    assert.equal(url.pathname, '/v1/responses/upstream-lamp');
    return Response.json({ id: 'upstream-lamp', status: 'completed',
      output: [{ type: '3d_generation_call', content: [{ type: 'GLB', url: api.origin + '/triangle.glb' }] }] });
  });

  const quote = await service.quote({ mode: 'text', prompt: 'bronze lamp' });
  assert.equal(quote.billing, 'provider');
  assert.equal(quote.amount, null);
  const intent = { quoteId: quote.quoteId, requestId: 'single-lamp' };
  const [first, replay] = await Promise.all([service.generate(intent), service.generate(intent)]);
  assert.equal(first.taskId, replay.taskId);
  let result;
  for (let i = 0; i < 200; i++) {
    result = await service.get({ taskId: first.taskId });
    if (result.localState === 'STORED') break;
    await delay(10);
  }
  assert.equal(result.localState, 'STORED');
  assert.deepEqual(Buffer.from(fixture.assets.get(result.localAssetId).bytes), glb);
  const { generation } = fixture.assets.get(result.localAssetId);
  assert.equal(generation.provider, 'Tripo');
  assert.equal(generation.id, first.taskId);
  assert.ok(Number.isFinite(generation.startedAt));
  assert.equal(submissions, 1);
  assert.equal(downloads, 1);
  const restored = fixture.reopen();
  assert.equal((await restored.generate(intent)).localAssetId, result.localAssetId);
  await restored.bindPlacement({ taskId: first.taskId, localAssetId: result.localAssetId, projectId: 'intended-project' });
  await assert.rejects(restored.bindPlacement({ taskId: first.taskId, localAssetId: result.localAssetId, projectId: 'other' }),
    { code: 'PROJECT_CONFLICT' });
});

test('a downloaded third-party model survives a library outage and is saved after restart without contacting the API', async t => {
  const fixture = await setup(t);
  const service = fixture.reopen();
  const glb = await createTriangleGlb();
  const origin = new URL(fixture.original.endpoint).origin;
  const fetch = t.mock.method(globalThis, 'fetch', async address => {
    if (address === fixture.original.endpoint)
      return Response.json({ id: 'staged-lamp' });
    if (String(address) === origin + '/triangle.glb') return new Response(glb);
    assert.equal(address, fixture.original.endpoint + '/staged-lamp');
    return Response.json({ id: 'staged-lamp', status: 'completed',
      output: [{ type: '3d_generation_call', content: [{ type: 'GLB', url: origin + '/triangle.glb' }] }] });
  });
  const unavailable = t.mock.method(fixture.library, 'importAsset', async () => { throw new Error('Library offline'); });
  const quote = await service.quote({ mode: 'text', prompt: 'lamp' });
  const task = await service.generate({ quoteId: quote.quoteId, requestId: 'staged-lamp' });

  async function waitFor(client, state) {
    for (let i = 0; i < 200; i++) {
      const result = await client.get({ taskId: task.taskId });
      if (result.localState === state) return result;
      await delay(10);
    }
    assert.fail('Expected local state ' + state);
  }
  await waitFor(service, 'RETRY');
  assert.equal(fixture.assets.size, 0);
  unavailable.mock.restore();
  const reopened = fixture.reopen();
  await reopened.retryDownload({ taskId: task.taskId });
  const saved = await waitFor(reopened, 'STORED');
  assert.deepEqual(Buffer.from(fixture.assets.get(saved.localAssetId).bytes), glb);
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(await readdir(join(fixture.dir, 'tripo', 'downloads')), []);
});

test('OneAPI retries a failed delivery from the original response after reopening', async t => {
  const endpoint = 'https://gateway.example.invalid/v1';
  const fixture = await setup(t, { endpoint, model: 'v3.1-20260211' });
  const glb = await createTriangleGlb();
  const assetUrl = new URL('/signed/model.glb', endpoint).href;
  let resultUrl = 'https://asset.example:8443/model.glb';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(String(url));
    if (String(url) === assetUrl) {
      assert.equal(options.headers.Authorization, undefined);
      return new Response(glb);
    }
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    if (url === endpoint + '/responses') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { model: 'tripo-v3.1', background: true,
        input: [{ role: 'user', type: 'message', content: [{ type: 'input_text', text: 'basketball' }] }],
        tools: [{ type: '3d_generation' }] });
      fixture.select();
      return Response.json({ id: 'resp_basketball', status: 'queued' });
    }
    assert.equal(url, endpoint + '/responses/resp_basketball');
    assert.equal(options.method, 'GET');
    return Response.json({ id: 'resp_basketball', status: 'completed', output: [
      { type: '3d_generation_call', id: 'different_upstream_id', content: [
        { type: 'ZIP', url: 'https://unused.example/model.zip' }, { type: 'GLB', url: resultUrl }] }
    ] });
  });
  const quote = await fixture.reopen().quote({ mode: 'text', prompt: 'basketball' });
  assert.equal(quote.model, 'tripo-v3.1');
  const service = fixture.reopen();
  const intent = { quoteId: quote.quoteId, requestId: 'oneapi-basketball' };
  const task = await service.generate(intent);
  let result = task;
  for (let i = 0; i < 200 && result.localState !== 'FAILED'; i++) {
    await delay(10);
    result = await service.get({ taskId: task.taskId });
  }
  assert.equal(result.generationState, 'SUCCEEDED');
  assert.equal(result.reason, 'DOWNLOAD_HOST_DENIED');
  assert.deepEqual(result.downloadIssue, { check: 'port', host: 'asset.example' });
  resultUrl = assetUrl;
  const reopened = fixture.reopen();
  await reopened.retryDownload({ taskId: task.taskId });
  for (let i = 0; i < 200 && result.localState !== 'STORED'; i++) {
    await delay(10);
    result = await reopened.get({ taskId: task.taskId });
  }
  assert.equal(result.model, quote.model);
  assert.equal(result.localState, 'STORED');
  assert.deepEqual(Buffer.from(fixture.assets.get(result.localAssetId).bytes), glb);
  assert.equal((await fixture.reopen().generate(intent)).localAssetId, result.localAssetId);
  assert.equal((await reopened.retryDownload({ taskId: task.taskId })).localState, 'STORED');
  assert.deepEqual(calls, [endpoint + '/responses', endpoint + '/responses/resp_basketball', endpoint + '/responses/resp_basketball', assetUrl]);
});

for (const [provider, endpoint, model, submitUrl] of [
  ['Tripo', 'https://gateway.example.invalid/v1/responses', 'tripo-v3.1', 'https://gateway.example.invalid/v1/responses'],
  ['Custom', 'https://gateway.example/v1', 'my-3d-model', 'https://gateway.example/v1/responses']
]) test(provider + ' gateway reuses image quotes across restarts and submits the configured model to Responses', async t => {
  const fixture = await setup(t, { provider, endpoint, model });
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const picker = t.mock.method(require('../dist/node/desktop/model-image-input'), 'pickModelImage',
    async () => ({ bytes: png, name: 'basketball', mime: 'image/png' }));
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, submitUrl);
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.deepEqual(JSON.parse(options.body), { model, background: true, tools: [{ type: '3d_generation' }],
      input: [{ role: 'user', type: 'message', content: [{ type: 'input_image', image_url: 'data:image/png;base64,' + png.toString('base64') }] }] });
    return Response.json({ error: { code: 'invalid_image' } }, { status: 422 });
  });
  const first = await fixture.reopen().quote({ mode: 'image' });
  assert.equal(first.provider, providerIds[provider]);
  assert.equal(first.route, 'responses');
  const second = await fixture.reopen().quote({ mode: 'image', imageRef: first.imageRef });
  assert.equal(picker.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  const result = await fixture.reopen().generate({ quoteId: second.quoteId, requestId: 'oneapi-image' });
  assert.equal(result.generationState, 'FAILED');
  assert.equal(result.reason, 'PROVIDER_REQUEST_REJECTED');
  assert.equal(fetch.mock.callCount(), 1);
});

test('a changed selection or an uncertain provider reply never falls back or repeats a paid request', async t => {
  const fixture = await setup(t);
  const service = fixture.reopen();
  const quote = await service.quote({ mode: 'text', prompt: 'chair' });
  const intent = { requestId: 'chair', quoteId: quote.quoteId };
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('lost response'); });
  fixture.select();
  await assert.rejects(service.generate(intent), { code: 'PROFILE_DISABLED' });
  assert.equal(fetch.mock.callCount(), 0);
  fixture.select({ ...fixture.original, revision: 3 });
  const unknown = await service.generate(intent);
  assert.equal(unknown.generationState, 'SUBMISSION_UNKNOWN');
  fixture.select();
  assert.equal((await fixture.reopen().generate(intent)).taskId, unknown.taskId);
  assert.equal(fetch.mock.callCount(), 1);
  await assert.rejects(service.quote({ mode: 'text', prompt: 'chair' }), { code: 'NO_MATCHING_API' });
  await assert.rejects(service.generate({ ...intent, quoteId: 'tripo-q-' + randomUUID() }), { code: 'REQUEST_CONFLICT' });
  fixture.select({ ...fixture.original, provider: 'Unknown' });
  await assert.rejects(service.quote({ mode: 'text', prompt: 'chair' }), { code: 'UNSUPPORTED_PROVIDER' });
});

test('parallel skills with explicit API selections submit to their own endpoints and keys', async t => {
  const fixture = await setup(t);
  const meshy = { ...fixture.original, profileId: 'my-meshy', profileName: 'Meshy', provider: 'Meshy',
    model: 'meshy-7.1', endpoint: 'https://meshy.example/v1/responses', apiKey: 'mesh-key' };
  fixture.select(fixture.original, meshy);
  const service = fixture.reopen();
  const calls = new Map();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.set(url, options.headers.Authorization);
    throw new Error('response lost');
  });
  const input = { mode: 'text', prompt: 'table' };
  const [a, b] = await Promise.all(['tripo', 'meshy'].map(provider => service.start(input,
    { requestId: provider, target: { provider }, skill: { name: provider + '-builder' } }, async () => ({ prefer: { provider } }))));
  assert.equal(a.task.profileId, fixture.original.profileId);
  assert.equal(b.task.profileId, meshy.profileId);
  assert.deepEqual(calls, new Map([
    [fixture.original.endpoint, 'Bearer test-key'],
    [meshy.endpoint, 'Bearer mesh-key']
  ]));
});

test('two skills route concurrently to different gateway models and direct submission replays after restart', async t => {
  const fixture = await setup(t, { provider: 'Custom', endpoint: 'https://gateway.example/v1', model: 'model-a' });
  const { original } = fixture;
  fixture.select(original, { ...original, model: 'model-b' }, { ...original, model: 'image-only', inputSupport: 'image' });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, original.endpoint + '/responses');
    requests.push(JSON.parse(options.body).model);
    throw new Error('response lost');
  });
  const input = { mode: 'text', prompt: 'chair' };
  const options = { requestId: 'direct-a', target: { model: 'model-a' }, skill: { name: 'skill-a' } };
  const service = fixture.reopen();
  const preferA = async () => ({ prefer: { model: 'model-a' } });
  const preferB = async () => ({ prefer: { model: 'model-b' } });
  const optionsList = await service.listApis();
  assert.deepEqual(optionsList.at(-1), { profileId: original.profileId, name: 'Personal', provider: 'custom',
    model: 'image-only', modes: ['image'], billing: 'provider' });
  const [a, b, retry] = await Promise.all([service.start(input, options, preferA),
    service.start(input, { requestId: 'direct-b', target: { model: 'model-b' }, skill: { name: 'skill-b' } }, preferB), service.start(input, options, preferA)]);
  assert.equal(a.status, 'submitted');
  assert.equal(a.task.model, 'model-a');
  assert.equal(b.task.model, 'model-b');
  assert.equal(retry.task.taskId, a.task.taskId);
  assert.equal(a.task.generationState, 'SUBMISSION_UNKNOWN');
  assert.deepEqual(requests.sort(), ['model-a', 'model-b']);
  await assert.rejects(service.start(input, { requestId: 'invalid', target: { model: 'image-only' } }, preferA), { code: 'UNSUPPORTED_INPUT_MODE' });
  const override = await service.quote(input, { target: { model: 'model-b' }, skill: await preferA() });
  assert.equal(override.model, 'model-b');
  fixture.select();
  const restored = fixture.reopen();
  assert.equal((await restored.start(input, options, () => assert.fail('should reuse the intent'))).task.taskId, a.task.taskId);
  await assert.rejects(restored.start({ ...input, prompt: 'lamp' }, options, preferA), { code: 'REQUEST_CONFLICT' });
  await assert.rejects(restored.start(input, { requestId: 'disabled' }, preferA), { code: 'NO_MATCHING_API' });
  assert.equal(requests.length, 2);
});

test('an uncertain Meshy refine submission stays attached to its preview after Studio restarts', async t => {
  const endpoint = 'https://gateway.example/v1/responses';
  const fixture = await setup(t, { provider: 'Meshy', endpoint, model: 'meshy-7.1' });
  const submissions = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    if (options.method === 'GET') {
      assert.equal(url, endpoint + '/preview');
      return Response.json({ id: 'preview', status: 'completed', output: [
        { type: '3d_generation_call', content: [{ type: 'GLB', url: 'https://assets.meshy.ai/preview.glb' }] }] });
    }
    const body = JSON.parse(options.body).tools[0];
    submissions.push(body.mode);
    if (body.mode === 'refine') {
      assert.equal(body.input_task_id, 'preview');
      throw Error('lost refinement reply');
    }
    return Response.json({ id: 'preview' });
  });
  const service = fixture.reopen();
  const quote = await service.quote({ mode: 'text', prompt: 'basketball' });
  assert.deepEqual(quote.stages, ['preview', 'refine']);
  const intent = { requestId: 'single-mesh', quoteId: quote.quoteId };
  const task = await service.generate(intent);
  let current;
  for (let i = 0; i < 200; i++) {
    await delay(10);
    current = await service.get({ taskId: task.taskId });
    if (current.generationState === 'SUBMISSION_UNKNOWN' && submissions.length === 2) break;
  }
  assert.equal(current.generationState, 'SUBMISSION_UNKNOWN');
  assert.equal(current.localAssetId, undefined);
  const recovered = await fixture.reopen().generate(intent);
  assert.equal(recovered.taskId, task.taskId);
  assert.deepEqual(submissions, ['preview', 'refine']);
});

test('an authorized attachment quotes the exact local bytes without a picker or upstream upload', async t => {
  const { quoteGeneration } = require('../dist/node/runtime/model-generation-input');
  const fixture = await setup(t);
  const pick = t.mock.method(require('../dist/node/desktop/model-image-input'), 'pickModelImage', () => {
    throw Error('Attached images must not open the picker');
  });
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('Quoting must not upload the image'); });
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const input = { mode: 'image', expectedProvider: 'tripo',
    imageAttachment: { mime: 'image/png', name: 'test crop', data: bytes.toString('base64') } };
  assert.equal(quoteGeneration.safeParse({ ...input, expectedProvider: undefined }).success, false);
  assert.equal(quoteGeneration.safeParse({ ...input, imageRef: 'another' }).success, false);
  assert.equal(quoteGeneration.safeParse({ ...input, imageAttachment: { ...input.imageAttachment, name: '../file' } }).success, false);
  const quote = await fixture.reopen().quote(quoteGeneration.parse(input));
  assert.equal(quote.provider, 'tripo');
  const reused = await fixture.reopen().quote({ mode: 'image', imageRef: quote.imageRef });
  assert.equal(reused.provider, 'tripo');
  const journal = JSON.parse(await readFile(join(fixture.dir, 'tripo', 'tasks.json')));
  assert.equal(JSON.stringify(journal).includes(input.imageAttachment.data), false);
  const files = await require('node:fs/promises').readdir(join(fixture.dir, 'tripo', 'references'));
  assert.equal(files.length, 2);
  for (const file of files) assert.deepEqual(await readFile(join(fixture.dir, 'tripo', 'references', file)), bytes);
  await assert.rejects(fixture.reopen().quote({ ...input, imageAttachment: { ...input.imageAttachment, mime: 'image/jpeg' } }),
    { code: 'INVALID_IMAGE' });
  assert.equal(pick.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('starting with an attachment selects the named enabled provider and binds retries to the original image', async t => {
  const fixture = await setup(t);
  fixture.select(fixture.original, { ...fixture.original, provider: 'Meshy', profileId: 'mesh',
    endpoint: 'https://mesh.example/v1/responses', model: 'meshy-7.1' });
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('lost reply'); });
  const imageAttachment = { name: 'front.png', mime: 'image/png', data: 'iVBORw0KGgo=' };
  const input = { mode: 'image', expectedProvider: 'meshy', imageAttachment };
  const options = { requestId: 'image-start' };
  const readSkill = async () => ({ prefer: { provider: 'tripo' } });
  const first = await fixture.reopen().start(input, options, readSkill);
  assert.equal(first.task.provider, 'meshy');
  const retry = await fixture.reopen().start(input, options, readSkill);
  assert.equal(retry.task.taskId, first.task.taskId);
  await assert.rejects(fixture.reopen().start({ ...input, imageAttachment: { ...imageAttachment, data: 'iVBORw0KGgoA' } },
    options, readSkill), { code: 'REQUEST_CONFLICT' });
  assert.equal(request.mock.callCount(), 1);
});

test('a named image provider is checked before selection or upload', async t => {
  const fixture = await setup(t);
  const pick = t.mock.method(require('../dist/node/desktop/model-image-input'), 'pickModelImage', async () => { throw Error('unexpected picker'); });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request'); });
  await assert.rejects(fixture.reopen().quote({ mode: 'image', expectedProvider: 'meshy' }), { code: 'PROFILE_CHANGED' });
  assert.equal(pick.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('legacy Tripo preparations migrate atomically and reuse an existing upload after restart', async t => {
  const plain = 'canary-upload-token', privateUrl = 'https://assets.example/private?sig=canary';
  const vault = new Map();
  const secrets = { seal(value) { const k = randomUUID(); vault.set(k, value); return k; }, open(k) { return vault.get(k); } };
  const fixture = await setup(t, { endpoint: 'https://openapi.tripo3d.ai/v3' }, secrets);
  const quote = await fixture.reopen().quote({ mode: 'text', prompt: 'fixture' });
  const file = join(fixture.dir, 'tripo', 'tasks.json');
  const old = JSON.parse(await readFile(file));
  old.version = 1;
  old.quotes[0].input = { mode: 'image', fileToken: plain, mime: 'image/png' };
  await writeFile(file, JSON.stringify(old));
  const retry = await fixture.reopen().quote({ mode: 'image', imageRef: quote.quoteId });
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/image-to-model') && JSON.parse(options.body).input === plain)
      return Response.json({ code: 2010, reason: privateUrl }, { status: 402 });
    throw Error('Unexpected provider call');
  });
  const intent = { quoteId: retry.quoteId, requestId: 'migrated-lamp' };
  const task = await fixture.reopen().generate(intent);
  assert.equal(task.reason, 'PROVIDER_INSUFFICIENT_CREDIT');
  assert.equal((await fixture.reopen().generate(intent)).taskId, task.taskId);
  assert.equal(fetch.mock.callCount(), 1);
  const visible = JSON.stringify([retry, task, JSON.parse(await readFile(file))]);
  for (const value of [plain, privateUrl, 'test-key']) assert.ok(!visible.includes(value));
});

test('Tripo Responses quotes keep temporary image links private and forward the original URL once', async t => {
  const vault = new Map();
  const secrets = { seal(value) { const k = randomUUID(); vault.set(k, value); return k; }, open(k) { return vault.get(k); } };
  const endpoint = 'https://gateway.example.invalid/v1/responses';
  const fixture = await setup(t, { endpoint }, secrets);
  const url = 'https://example.s3.amazonaws.com/hall.jpg?sig=private-fixture';
  const input = { mode: 'image', expectedProvider: 'tripo', imageLink: { name: 'hall', url } };
  const schema = require('../dist/node/runtime/model-generation-input').quoteGeneration;
  assert.ok(schema.safeParse(input).success);
  for (const invalid of [{ imageRef: 'other' }, { mode: 'text', prompt: 'hall' }, { expectedProvider: 'meshy' },
    { imageLink: { name: 'hall', url: 'http://localhost/hall.jpg' } }]) {
    assert.equal(schema.safeParse({ ...input, ...invalid }).success, false);
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (address, options) => {
    assert.equal(address, endpoint);
    assert.deepEqual(JSON.parse(options.body).input[0].content, [{ type: 'input_image', image_url: url }]);
    return Response.json({}, { status: 422 });
  });
  const q = await fixture.reopen().quote(input);
  const reused = await fixture.reopen().quote({ mode: 'image', imageRef: q.imageRef });
  const task = await fixture.reopen().generate({ quoteId: reused.quoteId, requestId: 'hall-link' });
  assert.equal(task.reason, 'PROVIDER_REQUEST_REJECTED');
  assert.equal(fetch.mock.callCount(), 1);
  assert.ok(!(await readFile(join(fixture.dir, 'tripo/tasks.json'), 'utf8')).includes('private-fixture'));
});

test('upgrade blocks an superseded quote and preview refinement but delivers an accepted result', async t => {
  const fixture = await setup(t);
  const filename = join(fixture.dir, 'profiles.json');
  const secrets = { seal: value => Buffer.from(value).toString('base64'), open: token => Buffer.from(token, 'base64').toString() };
  const profiles = new GenerationProfiles(filename, secrets);
  const endpoint = 'https://api.meshy.ai/openapi';
  const binding = { profileId: 'old-meshy', revision: 1, provider: 'Meshy', protocol: 'native', model: 'meshy-7.1', endpoint };
  const { profileId, revision, provider, model } = binding;
  const key = secrets.seal(JSON.stringify({ profileId, revision, provider, endpoint, key: 'legacy-key' }));
  await writeFile(filename, JSON.stringify({ version: 1, defaultId: profileId, revisions: [
    { id: profileId, revision, provider, endpoint, model, name: 'Meshy', vendor: 'Meshy', key }
  ] }));
  const quoteId = 'meshy-q-' + randomUUID();
  const preview = { id: 'meshy-t-' + randomUUID(), quoteId, requestId: 'preview', binding, mode: 'text', name: 'Preview',
    nextPoll: 0, upstreamId: 'preview', generationState: 'RUNNING', localState: 'PENDING' };
  const final = { ...preview, id: 'meshy-t-' + randomUUID(), quoteId: 'meshy-q-' + randomUUID(),
    requestId: 'refined', upstreamId: 'refined', previewId: 'older-preview' };
  await mkdir(join(fixture.dir, 'meshy'));
  await writeFile(join(fixture.dir, 'meshy', 'tasks.json'), JSON.stringify({ version: 2, tasks: [preview, final], quotes: [
    { id: quoteId, binding, name: 'Ongoing', expiresAt: Date.now() + 60000, input: { mode: 'text', prompt: 'lamp' } }
  ] }));
  const glb = await createTriangleGlb();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    requests.push([options.method ?? 'GET', url.pathname]);
    if (url.pathname === '/lamp.glb') {
      assert.equal(options.headers.Authorization, undefined);
      return new Response(glb);
    }
    assert.equal(options.headers.Authorization, 'Bearer legacy-key');
    assert.equal(options.method, 'GET');
    const id = url.pathname.split('/').pop();
    return Response.json({ id, status: 'SUCCEEDED', model_urls: { glb: 'https://api.meshy.ai/lamp.glb' } });
  });
  const service = fixture.reopen(profiles);
  assert.equal((await service.listApis())[0].provider, 'meshy');
  await profiles.save({ id: profileId, revision, provider: 'Fal.ai', name: 'New', vendor: 'Fal.ai',
    endpoint: 'https://queue.fal.run', model: 'meshy/v7.1' }, 'new-key', 'enabled');
  await assert.rejects(service.generate({ quoteId, requestId: 'fresh-submission' }), { code: 'PROFILE_DISABLED' });
  assert.deepEqual(requests, []);
  let previewResult, finalResult;
  for (let i = 0; i < 200; i++) {
    previewResult = await service.get({ taskId: preview.id });
    finalResult = await service.get({ taskId: final.id });
    if (previewResult.generationState === 'FAILED' && finalResult.localState === 'STORED') break;
    await delay(5);
  }
  assert.equal(previewResult.reason, 'PROFILE_DISABLED');
  assert.equal(finalResult.localState, 'STORED', finalResult.reason);
  assert.deepEqual(requests.map(([method]) => method), ['GET', 'GET', 'GET']);
});

for (const [family, resultOwner] of [
  ['meshy/v7.1', 'fal-ai/meshy'],
  ['tripo3d/h3.5', 'tripo3d/h3.5']
]) test('Fal.ai ' + family + ' text and image generation use the saved Queue key and store GLB results', async t => {
  const fixture = await setup(t);
  const secrets = { seal: value => Buffer.from(value).toString('base64'), open: token => Buffer.from(token, 'base64').toString() };
  const profiles = new GenerationProfiles(join(fixture.dir, 'profiles.json'), secrets);
  const endpoint = 'https://queue.fal.run';
  await profiles.initialize({ profiles: [], defaultId: null });
  await profiles.save({ id: 'fal', provider: 'Fal.ai', name: 'Fal Test', vendor: 'Fal.ai', endpoint,
    model: family === 'meshy/v7.1' ? family : family + '/text-to-3d',
    models: family === 'meshy/v7.1' ? undefined : [family + '/text-to-3d', family + '/image-to-3d'] },
    'fal-key');
  const service = fixture.reopen(profiles);
  assert.deepEqual((await service.listApis()).map(option => [option.provider, option.modes]),
    family === 'meshy/v7.1' ? [['fal', ['text', 'image']]]
      : [['fal', ['text']], ['fal', ['image']]]);
  const glb = await createTriangleGlb();
  const submissions = [];
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    if (url.pathname === '/lamp.glb') {
      assert.equal(options.headers.Authorization, undefined);
      return new Response(glb);
    }
    assert.equal(url.origin, endpoint);
    assert.equal(options.headers.Authorization, 'Key fal-key');
    if (options.method === 'POST') {
      const mode = url.pathname.includes('/text-to-3d') ? 'text' : 'image';
      assert.equal(url.pathname, '/' + family + '/' + mode + '-to-3d');
      submissions.push([mode, JSON.parse(options.body)]);
      return Response.json({ request_id: mode, response_url: endpoint + '/' + resultOwner + '/requests/' + mode });
    }
    if (url.pathname.endsWith('/status')) {
      const id = url.pathname.split('/').at(-2);
      return Response.json({ request_id: id, status: 'COMPLETED' });
    }
    const file = { url: endpoint + '/lamp.glb' };
    return Response.json(family === 'meshy/v7.1' ? { model_glb: file } : { model_mesh: file });
  });

  const image = { name: 'lamp.png', mime: 'image/png', data: 'iVBORw0KGgo=' };
  const target = { provider: 'fal', profileId: 'fal' };
  for (const input of [{ mode: 'text', prompt: 'bronze lamp' }, { mode: 'image', expectedProvider: 'fal', imageAttachment: image }]) {
    const requestId = 'fal-' + input.mode;
    const explicit = family === 'meshy/v7.1' ? target : { ...target, model: family + '/' + input.mode + '-to-3d' };
    const started = await service.start(input, { requestId, target: explicit, targetProjectId: 'intended-project' }, async () => undefined);
    assert.equal(started.status, 'submitted');
    let result;
    for (let i = 0; i < 200; i++) {
      result = await service.get({ taskId: started.task.taskId });
      if (result.localState === 'STORED') break;
      await delay(5);
    }
    assert.equal(result.localState, 'STORED', result.reason);
    await service.bindPlacement({ taskId: result.taskId, localAssetId: result.localAssetId, projectId: 'intended-project' });
  }
  assert.deepEqual(submissions, [['text', { prompt: 'bronze lamp' }], ['image', { image_url: 'data:image/png;base64,' + image.data }]]);
  assert.equal(fixture.assets.size, 2);
});

test('Ark chat attachment restores a zipped GLB by retrying delivery on the original task', async t => {
  const { generationDefaults } = require('../dist/node/shared/generation-profiles');
  const { startGeneration } = require('../dist/node/runtime/model-generation-input');
  const { ZipFile } = require('yazl');
  const { buffer } = require('node:stream/consumers');
  const config = generationDefaults['火山方舟'];
  const fixture = await setup(t);
  const profiles = new GenerationProfiles(join(fixture.dir, 'profiles.json'), {
    seal: value => Buffer.from(value).toString('base64'), open: token => Buffer.from(token, 'base64').toString()
  });
  await profiles.initialize({ profiles: [], defaultId: null });
  await profiles.save({ ...config, id: 'ark-profile', provider: '火山方舟', name: 'Seed3D', vendor: '火山方舟' }, 'test-key', 'default');
  const service = fixture.reopen(profiles);
  assert.deepEqual((await service.listApis()).map(api => [api.provider, api.modes]), [['ark', ['image']]]);
  const image = await require('sharp')({ create: { width: 300, height: 300, channels: 3, background: 'red' } }).png().toBuffer();
  const { requestId, target, ...input } = startGeneration.parse({
    mode: 'image', expectedProvider: 'ark', target: { provider: 'ark', model: config.model }, requestId: 'ark-image',
    imageAttachment: { name: 'lamp.png', mime: 'image/png', data: image.toString('base64') }
  });
  const glb = await createTriangleGlb();
  const zip = new ZipFile();
  zip.addBuffer(glb, 'output/model.glb');
  zip.addBuffer(image, 'output/preview.png');
  const zipBytes = buffer(zip.outputStream);
  zip.end();
  const archive = await zipBytes;
  let submissions = 0;
  let downloads = 0;
  const tasks = config.endpoint + '/contents/generations/tasks';
  const resultUrl = new URL('/result.zip', config.endpoint).href;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) === resultUrl) {
      assert.equal(options.headers.Authorization, undefined);
      downloads++;
      return new Response(downloads === 1 ? Buffer.from('invalid ZIP') : archive);
    }
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    if (String(url) === tasks) {
      submissions++;
      assert.deepEqual(JSON.parse(options.body), { model: config.model, file_format: 'glb',
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + input.imageAttachment.data } }] });
      return Response.json({ id: 'cgt-1' });
    }
    assert.equal(String(url), tasks + '/cgt-1');
    return Response.json({ id: 'cgt-1', status: 'succeeded', content: { file_url: resultUrl } });
  });
  const { task } = await service.start(input, { requestId, target }, async () => undefined);
  async function waitForLocalState(service, state) {
    for (let i = 0; i < 200; i++) {
      const current = await service.get({ taskId: task.taskId });
      if (current.localState === state) return current;
      await delay(10);
    }
    assert.fail('Ark task did not reach ' + state);
  }
  assert.equal((await waitForLocalState(service, 'FAILED')).reason, 'INVALID_GLB');
  const restored = fixture.reopen(profiles);
  await restored.retryDownload({ taskId: task.taskId });
  const result = await waitForLocalState(restored, 'STORED');
  assert.deepEqual(fixture.assets.get(result.localAssetId).bytes, glb);
  const replay = await restored.start(input, { requestId, target }, async () => undefined);
  assert.equal(replay.task.taskId, task.taskId);
  assert.equal(submissions, 1);
  assert.equal(downloads, 2);
});

test('3D uses the saved model before skill preferences and asks when its input is incompatible', async t => {
  const fixture = await setup(t);
  const service = fixture.reopen();
  const input = { mode: 'text', prompt: 'lamp' };
  const alternate = { ...fixture.original, profileId: 'alternate', model: 'alternate-model' };
  const routing = { skill: { prefer: { profileId: alternate.profileId } } };
  fixture.select(fixture.original, alternate);
  assert.equal((await service.quote(input, routing)).model, fixture.original.model);
  fixture.select({ ...fixture.original, inputSupport: 'image' }, alternate);
  await assert.rejects(service.quote(input, routing), { code: 'UNSUPPORTED_INPUT_MODE' });
  await assert.rejects(service.quote(input, { maxCredits: 0 }), { code: 'BUDGET_UNAVAILABLE' });
  assert.equal((await service.quote(input, { target: { profileId: alternate.profileId } })).model, alternate.model);
});

test('the planner asks before using another provider if the default was filtered out', async t => {
  const fixture = await setup(t);
  fixture.select({ ...fixture.original, hasKey: false }, { ...fixture.original, profileId: 'alternate' });
  const apis = await fixture.reopen().listApis();
  assert.equal(apis.length, 1);
  assert.equal(apis[0].default, undefined);
  const plan = (options, ...args) => JSON.parse(require('node:child_process').execFileSync(
    process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c',
      'import sys,json; from plan_generation import plan_generation; print(json.dumps(plan_generation([{}],json.load(sys.stdin),*sys.argv[1:])))',
      ...args], { cwd: join(__dirname, '../src/skills/studio-scene-build/blender/scripts'), input: JSON.stringify(options) }
  ))[0];
  assert.equal(plan(apis).route, 'ask');
  assert.equal(plan(apis, 'alternate').target.profileId, 'alternate');
  assert.equal(plan([{ ...apis[0], default: true }]).route, 'studio');
  assert.equal(plan([]).route, 'local');
});
