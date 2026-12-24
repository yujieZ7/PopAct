const assert = require('node:assert/strict');
const test = require('node:test');
const { listFalModelInputs, listNativeGenerationModels } = require('../dist/node/desktop/native-model-catalog');

function endpoint(id, field, output, path = '/' + id) {
  const body = properties => ({ content: { 'application/json': { schema: { properties } } } });
  const input = body({ [field]: { type: 'string' } });
  input.content['application/json'].schema.required = [field];
  return { endpoint_id: id, openapi: { paths: {
    [path]: { post: { requestBody: input } },
    [path + '/requests/{request_id}']: { get: { responses: { 200: body(output) } } }
  } } };
}

test('fal looks up exact endpoints for a family and does not invent support for missing endpoints', async t => {
  const text = endpoint('meshy/v7.1/text-to-3d', 'prompt', { model_glb: {} });
  const image = endpoint('meshy/v7.1/image-to-3d', 'image_url', { model_glb: {} });
  let models = [text, image];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(new URL(url).searchParams.getAll('endpoint_id'), [text.endpoint_id, image.endpoint_id]);
    return Response.json({ models, has_more: false, next_cursor: null });
  });
  const lookup = () => listFalModelInputs('3d', ['meshy/v7.1']);
  assert.deepEqual((await lookup())['meshy/v7.1'], ['text', 'image']);
  models = [image];
  assert.deepEqual((await lookup())['meshy/v7.1'], ['image']);
  models = [];
  assert.equal((await lookup())['meshy/v7.1'], undefined);
});

test('fal reads optional audio from an aliased video endpoint outside the first catalog page', async t => {
  const id = 'wan/v2.6/text-to-video';
  const path = '/fal-ai/wan-26-t2v/text-to-video';
  const video = endpoint(id, 'prompt', { video: { properties: { url: {} } } }, path);
  video.openapi.paths[path].post.requestBody.content['application/json'].schema.properties.audio_url = { type: 'string' };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.deepEqual(new URL(url).searchParams.getAll('endpoint_id'), [id]);
    return Response.json({ models: [video], has_more: false, next_cursor: null });
  });
  assert.deepEqual((await listFalModelInputs('video', [id]))[id], ['text', 'audio']);
});

test('Tripo joins explicit model parameters to active IDs and tolerates missing documentation', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('models-and-versions.md')) return new Response('## 3D Generation Models\n| `v1` |\n| `v2` |\n| `P3` |');
    if (url.endsWith('/p.md')) return new Response(null, { status: 503 });
    const image = url.includes('image-to-model');
    return new Response('### model\n- `v1`\n- `retired`\n' + (image ? '- `v2`\n' : '') + '### other\n- `P3`');
  });
  const models = await listNativeGenerationModels('Tripo');
  assert.deepEqual(Object.fromEntries(models.map(m => [m.id, m.inputs])), { v1: ['text', 'image'], v2: ['image'], P3: undefined });
});
