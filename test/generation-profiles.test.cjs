require('./fixtures/deployment-hosts.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { GenerationProfiles } = require('../dist/node/desktop/generation-profiles');

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-provider-profiles-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'providers.json');
  const vault = new Map();
  const keys = {
    seal(value) { const token = randomUUID(); vault.set(token, value); return token; },
    open(token) { if (!vault.has(token)) throw new Error('Locked'); return vault.get(token); }
  };
  const open = () => new GenerationProfiles(filename, keys);
  return { open, filename, keys, store: open() };
}
const fal = { id: 'fal-primary', provider: 'Fal.ai', vendor: 'Fal.ai', name: 'Personal',
  endpoint: 'https://queue.fal.run', model: 'meshy/v7.1' };
const legacy = { id: 'tripo', provider: 'Tripo', vendor: 'Tripo', name: 'Legacy',
  endpoint: 'https://api.example/v1/responses', model: 'v3.1-20260211' };

test('saving the dialog commits Fal.ai configurations atomically', async t => {
  const { store, open, filename } = await setup(t);
  await store.initialize({ profiles: [], defaultId: null });
  const first = { profile: fal, key: 'first-key', access: 'enabled' };
  const second = { ...fal, id: 'second', name: 'Second' };
  const incomplete = { ...fal, id: 'draft', name: '', model: '' };
  const batch = { profiles: [first, { profile: second, key: 'second-key', access: 'enabled' },
    { profile: incomplete, access: 'disabled' } ] };

  await assert.rejects(store.saveAll({ ...batch, profiles: [first, { profile: second, access: 'enabled' }] }), /API_KEY_REQUIRED/);
  await assert.rejects(store.saveAll({ ...batch, profiles: [first, { profile: { ...legacy, provider: 'Custom' }, access: 'disabled' }] }), /UNSUPPORTED_PROVIDER/);
  assert.deepEqual(await open().settings(), { profiles: [], defaultId: null, enabledIds: [] });

  const saved = await store.saveAll(batch);
  assert.deepEqual(saved.enabledIds, [fal.id, 'second']);
  assert.deepEqual(saved.profiles.map(({ id, hasKey }) => [id, hasKey]), [[fal.id, true], ['second', true], ['draft', false]]);
  assert.deepEqual(saved.profiles[2].models, []);
  assert.deepEqual(await open().settings(), saved);
  assert.equal((await store.credentials(fal.id, 1)).apiKey, 'first-key');
  assert.doesNotMatch(await readFile(filename, 'utf8'), /first-key|second-key/);
});

test('upgrading keeps Tripo and Meshy gateway access and original task credentials', async t => {
  const { store, open, filename, keys } = await setup(t);
  const profiles = [
    legacy, fal, { ...legacy, id: 'meshy', provider: 'Meshy' }, { ...legacy, id: 'lux3d', provider: 'Lux3D' },
    { ...legacy, id: 'custom', provider: 'Custom' }, { ...fal, id: 'proxy', endpoint: 'https://gateway.example/v1' }
  ];
  const revisions = profiles.map((p, i) => ({ ...p, revision: 1, key: keys.seal(JSON.stringify({
    profileId: p.id, revision: 1, provider: p.provider, endpoint: p.endpoint, key: 'key-' + i
  })) }));
  await writeFile(filename, JSON.stringify({ version: 1, defaultId: legacy.id, revisions,
    enabledIds: [legacy.id, fal.id, null, 'meshy', 'lux3d', 'custom', 'proxy'] }));

  const settings = await store.settings();
  assert.equal(settings.defaultId, legacy.id);
  assert.deepEqual(settings.enabledIds, [legacy.id, fal.id, 'meshy']);
  assert.deepEqual(settings.profiles.map(p => [p.id, p.hasKey]), [[legacy.id, true], [fal.id, true], ['meshy', true]]);
  assert.deepEqual((await store.candidates()).map(p => p.kind === 'custom' ? p.provider : p.kind), ['Tripo', 'Fal.ai', 'Meshy']);
  assert.equal(await store.isEnabled(null), false);
  for (const profile of profiles.filter(p => !settings.enabledIds.includes(p.id))) {
    assert.equal(await store.isEnabled(profile.id), false);
    if (profile.provider === 'Lux3D') {
      await assert.rejects(store.credentials(profile.id, 1), /GENERATION_PROFILE_MISSING/);
      continue;
    }
    const { provider, endpoint } = await store.credentials(profile.id, 1);
    assert.deepEqual({ provider, endpoint }, { provider: profile.provider, endpoint: profile.endpoint });
  }
  assert.equal((await store.credentials(fal.id, 1)).apiKey, 'key-1');
  assert.deepEqual((await open().settings()).enabledIds, [legacy.id, fal.id, 'meshy']);
});

test('a retired legacy default does not implicitly enable official generation', async t => {
  const { store, open, filename } = await setup(t);
  const profile = { ...legacy, endpoint: 'https://user:legacy-url-secret@models.example' };
  await assert.rejects(store.candidates(), /GENERATION_SOURCE_NOT_READY/);
  const settings = await store.initialize({ profiles: [profile, fal], defaultId: legacy.id });
  assert.deepEqual(settings.enabledIds, []);
  assert.deepEqual(settings.profiles.map(p => p.id), [fal.id]);
  assert.deepEqual(await open().candidates(), []);
  assert.equal(await store.isEnabled(null), false);
  await assert.rejects(store.credentials(legacy.id, 1), /API_KEY_REQUIRED/);
  assert.doesNotMatch(await readFile(filename, 'utf8'), /legacy-url-secret/);
});

test('Fal.ai settings require its Queue endpoint and old quotes stay bound to their original revision', async t => {
  const { store, open } = await setup(t);
  await store.initialize({ profiles: [], defaultId: null });
  for (const provider of ['Custom']) {
    await assert.rejects(store.save({ ...fal, provider }, 'key'), /UNSUPPORTED_PROVIDER/);
  }
  for (const endpoint of ['https://other.example', fal.endpoint + '/v1/responses', 'https://queue.fal.run:444']) {
    await assert.rejects(store.save({ ...fal, endpoint }, 'key'), /INVALID_ENDPOINT/);
  }

  const [original] = (await store.save({ ...fal, endpoint: fal.endpoint + '/' }, 'original-key')).profiles;
  assert.equal(original.endpoint, fal.endpoint);
  assert.equal(await store.isEnabled(fal.id, original), true);
  const [rotated] = (await store.save(original, 'rotated-key')).profiles;
  assert.equal(await store.isEnabled(fal.id, original), false);
  assert.equal(await store.isEnabled(fal.id, rotated), true);
  assert.equal(await store.isEnabled(fal.id, { ...rotated, endpoint: 'https://other.example' }), false);
  await assert.rejects(store.save(original, 'stale-key'), /PROFILE_CONFLICT/);
  assert.equal((await open().credentials(fal.id, original.revision)).apiKey, 'original-key');
  assert.equal((await open().credentials(fal.id, rotated.revision)).apiKey, 'rotated-key');
});

test('Fal.ai model selections route independently and historical revisions retain removed models', async t => {
  const { store, open } = await setup(t);
  await store.initialize({ profiles: [fal], defaultId: fal.id });
  const [original] = (await store.save((await store.settings()).profiles[0], 'provider-key')).profiles;
  const models = [original.model, 'fal-ai/trellis'];
  const [selected] = (await store.save({ ...original, models, modelInputs: { [models[1]]: 'image' } })).profiles;
  assert.deepEqual((await open().candidates()).map(s => [s.model, s.inputSupport]), [[models[0], 'both'], [models[1], 'image']]);
  const [removed] = (await store.save({ ...selected, models: [models[0]], modelInputs: undefined })).profiles;
  assert.equal((await store.credentials(fal.id, selected.revision, models[1])).model, models[1]);
  for (const revision of [original.revision, removed.revision]) {
    await assert.rejects(store.credentials(fal.id, revision, models[1]), /GENERATION_MODEL_MISSING/);
  }
});

test('retired native catalogs are rejected before making requests', async () => {
  const { listNativeGenerationModels } = require('../dist/node/desktop/native-model-catalog');
  for (const provider of ['Custom']) {
    await assert.rejects(listNativeGenerationModels(provider), { code: 'INVALID_PROVIDER_CONFIG' });
  }
});

test('Tripo and Meshy direct profiles retain models, access and encrypted keys after restart', async t => {
  const { store, open, filename } = await setup(t);
  await store.initialize({ profiles: [], defaultId: null });
  const { generationDefaults } = require('../dist/node/shared/generation-profiles');
  const profiles = ['Tripo', 'Meshy'].map(provider => ({
    profile: { ...generationDefaults[provider], id: provider, provider, name: provider, vendor: provider },
    access: 'enabled', key: provider + '-secret'
  }));
  const saved = await store.saveAll({ profiles });
  const reopened = open();
  assert.deepEqual(await reopened.settings(), saved);
  for (const { profile, key } of profiles) {
    assert.equal(await reopened.isEnabled(profile.id), true);
    assert.equal((await reopened.credentials(profile.id, 1)).apiKey, key);
  }
  assert.deepEqual((await reopened.candidates()).map(p => p.model), profiles.map(p => p.profile.model));
  const original = saved.profiles.find(profile => profile.provider === 'Tripo');
  const proxy = { ...original, endpoint: 'https://proxy.example/v3' };
  await assert.rejects(reopened.save(proxy), /API_KEY_REQUIRED/);
  await reopened.save(proxy, 'proxy-key');
  assert.equal((await open().credentials(proxy.id, 2)).apiKey, 'proxy-key');
  assert.doesNotMatch(await readFile(filename, 'utf8'), /Tripo-secret|Meshy-secret/);
});

test('Tripo and Meshy can save and enable a OneAPI v1 base URL', async t => {
  const { store, open } = await setup(t);
  const { generationDefaults, generationProtocol } = require('../dist/node/shared/generation-profiles');
  const endpoint = 'https://gateway.example.invalid/v1';
  await store.initialize({ profiles: [], defaultId: null });
  for (const provider of ['Tripo', 'Meshy']) {
    const profile = { ...generationDefaults[provider], endpoint, provider, id: provider, vendor: provider, name: provider };
    await store.save(profile, 'test-key', 'enabled');
    const saved = (await open().settings()).profiles.find(p => p.id === provider);
    assert.equal(await open().isEnabled(provider, saved), true);
    assert.equal(generationProtocol(saved.endpoint, saved.provider), 'responses');
  }
});

test('3D model switches persist independently of provider access and the selected default', async t => {
  const { store, open } = await setup(t);
  await store.initialize({ profiles: [], defaultId: null });
  const other = 'fal-ai/trellis';
  const profile = { ...fal, models: [other, fal.model], disabledModels: [fal.model] };
  await store.saveAll({ profiles: [{ profile, key: 'key', access: 'default' }] });
  const restored = open();
  assert.deepEqual((await restored.candidates()).map(source => source.model ?? source.kind), [other]);
  const [saved] = (await restored.settings()).profiles;
  await restored.save({ ...saved, disabledModels: [] }, undefined, 'default');
  assert.deepEqual((await open().candidates()).map(source => source.model ?? source.kind), [other, fal.model]);
});

test('untouched 3D defaults are empty, but explicitly selected models survive', async t => {
  const { store } = await setup(t);
  const { generationDefaults, configurableGenerationProviders, addedModels } = require('../dist/node/shared/generation-profiles');
  const profiles = configurableGenerationProviders.map(provider => ({
    id: provider, provider, name: provider, vendor: provider, ...generationDefaults[provider]
  }));
  const selected = { ...profiles[0], id: 'saved', models: [profiles[0].model] };
  const result = await store.initialize({ defaultId: null, profiles: [...profiles, selected] });
  for (const profile of result.profiles) assert.deepEqual(addedModels(profile), profile.id === 'saved' ? selected.models : []);
});

test('Ark 3D uses only bound or supplied credentials and the catalog must include the supported model', async t => {
  const { store } = await setup(t);
  const provider = '火山方舟';
  const { endpoint, model } = require('../dist/node/shared/generation-profiles').generationDefaults[provider];
  await store.initialize({ profiles: [], defaultId: null });
  await store.save(fal, 'unrelated', 'disabled');
  let data = [{ id: 'image-model' }];
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ data }));
  await assert.rejects(store.listModels(provider, fal.id), /API_KEY_REQUIRED/);
  await assert.rejects(store.listModels(provider, 'empty'), /API_KEY_REQUIRED/);
  assert.equal(request.mock.callCount(), 0);
  const profile = { id: 'ark', provider, endpoint, name: provider, vendor: provider, model: '', models: [] };
  await store.saveAll({ profiles: [{ profile, key: 'stored', access: 'disabled' }] });
  assert.deepEqual(await store.listModels(provider, 'ark'), []);
  assert.equal(request.mock.calls[0].arguments[0], endpoint + '/models');
  assert.equal(request.mock.calls[0].arguments[1].headers.Authorization, 'Bearer stored');
  data.push({ id: model, modalities: { input_modalities: ['image', 'text'] } });
  assert.deepEqual(await store.listModels(provider, 'ark', 'replacement'), [
    { id: model, output: '3d', input: 'image', inputs: ['text', 'image'] }
  ]);
  assert.equal(request.mock.calls[1].arguments[1].headers.Authorization, 'Bearer replacement');
  await store.listModels(provider, 'ark');
  assert.equal(request.mock.calls[2].arguments[1].headers.Authorization, 'Bearer stored');
});
