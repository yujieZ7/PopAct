const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { prepareUpdate, updateBaseUrl, packageRelease } = require('../scripts/update-feed.cjs');
const { ClientUpdater, clientRelease } = require('../dist/node/desktop/client-updater');
const { UpdateRegistry, compareReleases } = require('../dist/node/desktop/update-registry');

const payload = Buffer.from('stub installer');
const current = '0.1.0-20261127.1824';
const newer = '0.1.0-20261130.1234';
const filename = 'PopAct-0.1.0-win-x64.exe';
const metadata = { edition: 'open-source', version: newer, size: payload.length, sha256: createHash('sha256').update(payload).digest('hex') };
const feed = 'https://downloads.example.test/studio/';

test('only explicitly official packages carry an update feed', () => {
  assert.deepEqual(packageRelease(false, feed), { source: 'self-built', updateBaseUrl: '' });
  assert.deepEqual(packageRelease(true, feed.slice(0, -1)), { source: 'official', updateBaseUrl: feed });
  assert.throws(() => packageRelease(true), /STUDIO_UPDATE_BASE_URL/);
  assert.throws(() => packageRelease(true, 'http://example.test'), /HTTPS/);
});

test('runtime packaging and embedded origin determine access to updates', () => {
  const manifest = { version: current, updateBaseUrl: feed };
  for (const [packaged, marker, source] of [
    [false, 'official', 'source'], [false, undefined, 'source'], [true, 'self-built', 'self-built'],
    [true, undefined, 'unknown'], [true, 'future-edition', 'unknown'], [true, 'official', 'official']
  ]) {
    assert.deepEqual(clientRelease(packaged, { ...manifest, source: marker }),
      { version: current, source, updateBaseUrl: source === 'official' ? feed : undefined });
  }
});

test('release selection compares versions and build stamps for the local platform', async () => {
  assert.ok(compareReleases('0.10.0', '0.9.9-20261130.1234') > 0);
  const registry = new UpdateRegistry(feed, async url => {
    assert.equal(url, feed + 'win-x64.json');
    return Response.json(metadata);
  });
  assert.equal((await registry.latest(current, 'win-x64.exe')).version, newer);
  assert.equal(await registry.latest(newer, 'win-x64.exe'), null);
  assert.equal(await registry.latest('1.0.0', 'win-x64.exe'), null);
});

test('public feed configuration accepts HTTPS directories without embedded credentials', () => {
  assert.equal(updateBaseUrl(feed.slice(0, -1)), feed);
  assert.equal(updateBaseUrl(''), '');
  for (const url of ['http://example.test', 'https://user:password@example.test', feed + '?token=abc']) {
    assert.throws(() => updateBaseUrl(url));
  }
});

async function setup(t, request, base = feed, suffix = 'win-x64.exe') {
  const directory = await mkdtemp(join(tmpdir(), 'update-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const phases = [];
  let installed;
  let terminal = Promise.withResolvers();
  const updater = new ClientUpdater({
    current, suffix, directory,
    notify(state) {
      phases.push(state.phase);
      if (['current', 'error', 'ready'].includes(state.phase)) terminal.resolve(state);
    },
    install: async path => { installed = await readFile(path); }
  }, new UpdateRegistry(base, request));
  return { directory, updater, phases, installed: () => installed, check: async () => {
    terminal = Promise.withResolvers();
    updater.check();
    const result = await terminal.promise;
    await new Promise(resolve => setImmediate(resolve));
    return result;
  } };
}

test('Beta and production clients install their own verified package from a shared anonymous feed', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'update-feed-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const releases = [
    { target: 'win-x64', filename, payload },
    { target: 'beta-win-x64', filename: 'PopAct-0.1.0-beta-win-x64.exe', payload: Buffer.from('Beta installer') }
  ];
  for (const release of releases) {
    await writeFile(join(directory, release.filename), release.payload);
    await prepareUpdate(directory, newer, release.target);
  }
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push({ path: req.url, auth: req.headers.authorization, cookie: req.headers.cookie });
    try { res.end(await readFile(join(directory, 'updates', req.url))); }
    catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const release of releases) {
    const client = await setup(t, fetch, 'http://127.0.0.1:' + server.address().port + '/', release.target + '.exe');
    const pending = client.check();
    assert.equal(client.updater.check().phase, 'checking');
    assert.equal((await pending).phase, 'ready');
    assert.ok(client.phases.includes('downloading'));
    assert.equal(client.installed(), undefined);
    assert.equal(client.updater.check().phase, 'ready');
    await client.updater.install();
    assert.deepEqual(client.installed(), release.payload);
  }
  const paths = releases.flatMap(release => ['/' + release.target + '.json', '/' + newer + '/' + release.filename]);
  assert.deepEqual(requests, paths.map(path => ({ path, auth: undefined, cookie: undefined })));
});

test('an equal build never downloads or invokes an installer', async t => {
  const client = await setup(t, async url => {
    assert.equal(url, feed + 'win-x64.json');
    return Response.json({ ...metadata, version: current });
  });
  assert.equal((await client.check()).phase, 'current');
  await client.updater.install();
  assert.equal(client.installed(), undefined);
});

test('a corrupt download is removed and can be retried without exposing an installer', async t => {
  let corrupt = true;
  const client = await setup(t, async url => {
    if (url === feed + 'win-x64.json') return Response.json(metadata);
    return new Response(corrupt ? Buffer.alloc(payload.length) : payload);
  });
  assert.equal((await client.check()).phase, 'error');
  assert.deepEqual(await readdir(client.directory), []);
  await client.updater.install();
  assert.equal(client.installed(), undefined);
  corrupt = false;
  assert.equal((await client.check()).phase, 'ready');
});

test('an inaccessible public feed reports failure and retries anonymously', async t => {
  let attempt = 0;
  const client = await setup(t, async (_url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    return attempt++ === 0 ? new Response(null, { status: 401 }) : Response.json({ ...metadata, version: current });
  });
  assert.equal((await client.check()).phase, 'error');
  assert.equal((await client.check()).phase, 'current');
});

test('single local build archives its installer beside the sources without advertising an update', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-local-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, filename), payload);
  await prepareUpdate(directory, newer, 'win-x64', false);
  assert.deepEqual(await readFile(join(directory, 'updates', newer, filename)), payload);
  assert.deepEqual(await readdir(join(directory, 'updates')), [newer]);
});

test('a self-built installer is archived without replacing the official update manifest', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-local-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, filename), payload);
  await prepareUpdate(directory, newer, 'win-x64');

  const local = '0.1.0-local.20261222.1517';
  const localFilename = 'PopAct-' + local + '-win-x64.exe';
  await writeFile(join(directory, localFilename), payload);
  await prepareUpdate(directory, local, 'win-x64');

  assert.deepEqual(await readFile(join(directory, 'updates', local, localFilename)), payload);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'updates/win-x64.json'), 'utf8')), metadata);
});

test('another edition cannot advance the public update channel', async t => {
  const requests = [];
  const client = await setup(t, async url => {
    requests.push(url);
    return Response.json({ ...metadata, edition: 'pro' });
  });
  await client.check();
  assert.deepEqual(requests, [feed + 'win-x64.json']);
  assert.equal(client.installed(), undefined);
});
