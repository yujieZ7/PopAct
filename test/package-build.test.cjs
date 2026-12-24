const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { installerFilename } = require('../scripts/update-feed.cjs');

test('local builds and packages use public sites and reject test endpoints', t => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-endpoints-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.STUDIO_ENDPOINTS_FILE;
  delete env.STUDIO_PACKAGE_CHANNEL;
  const cwd = resolve(__dirname, '..');
  const script = "require('./scripts/deployment-hosts.cjs').deploymentHostsFile()";
  const selectedFile = () => execFileSync(process.execPath, ['-p', script], {
    cwd, env, encoding: 'utf8', stdio: 'pipe'
  }).trim();

  const publicFile = require.resolve('../src/shared/deployment-hosts.json');
  const publicHosts = require(publicFile);
  assert.equal(selectedFile(), publicFile);
  env.STUDIO_PACKAGE_CHANNEL = 'prod';
  assert.equal(selectedFile(), publicFile);
  env.STUDIO_ENDPOINTS_FILE = join(directory, 'override.json');
  const { modelImageStorageHosts, ...legacyHosts } = publicHosts;
  writeFileSync(env.STUDIO_ENDPOINTS_FILE, JSON.stringify({ ...legacyHosts, responsesGateway: 'gateway.example.test' }));
  assert.equal(selectedFile(), env.STUDIO_ENDPOINTS_FILE);
  for (const host of ['*.storage.example', 'https://storage.example', '127.0.0.1']) {
    writeFileSync(env.STUDIO_ENDPOINTS_FILE, JSON.stringify({ ...publicHosts, modelImageStorageHosts: [host] }));
    assert.throws(selectedFile, /exact lowercase DNS hostnames/, host);
  }

  for (const [field, value] of Object.entries({
    sit: 'sit.example.invalid',
    beta: 'beta.example.invalid',
    betaGlobal: 'global.example.invalid',
    testSettingsPath: '/settings'
  })) {
    writeFileSync(env.STUDIO_ENDPOINTS_FILE, JSON.stringify({ ...publicHosts, [field]: value }));
    assert.throws(selectedFile, /Leave test hostnames and the test settings path empty/, field);
  }

  delete env.STUDIO_UPDATE_BASE_URL;
  assert.throws(() => execFileSync(process.execPath, ['scripts/package.cjs', 'win-x64', '--official'], {
    cwd, env, stdio: 'pipe'
  }), /STUDIO_UPDATE_BASE_URL/);

  assert.throws(() => execFileSync(process.execPath, ['scripts/package.cjs', '--env', 'beta'], {
    cwd, env, stdio: 'pipe'
  }), /Expected --env prod/);
});

test('a production build writes its desktop configuration and bundles outside development output', t => {
  const root = resolve(__dirname, '..');
  const checkout = mkdtempSync(join(tmpdir(), 'studio-build-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  for (const dir of ['src', 'vendor', 'node_modules']) {
    symlinkSync(join(root, dir), join(checkout, dir), 'junction');
  }
  for (const file of ['scripts', 'package.json', 'tsconfig.json', 'tsconfig.node.json', 'rspack.config.cjs']) {
    cpSync(join(root, file), join(checkout, file), { recursive: true });
  }

  const devHosts = join(checkout, 'dist/node/shared/deployment-hosts.json');
  const publicHosts = require('../src/shared/deployment-hosts.json');
  const saved = JSON.stringify({ ...publicHosts, sit: 'sit.example.test', beta: 'beta.example.test', betaGlobal: 'global.example.test' });
  mkdirSync(join(checkout, 'dist/node/shared'), { recursive: true });
  writeFileSync(devHosts, saved);
  const output = join(checkout, 'dist/package-builds/prod-test');
  const stale = join(output, 'node/desktop/official-model-generation.js');
  mkdirSync(join(output, 'node/desktop'), { recursive: true });
  writeFileSync(stale, '');
  const env = { ...process.env, STUDIO_PACKAGE_CHANNEL: 'prod', STUDIO_PACKAGE_BUILD_DIR: output,
    STUDIO_PACKAGE_SOURCE: 'self-built', STUDIO_BUILD_ID: '20261222.1517' };
  const privateHosts = { ...publicHosts, modelImageStorageHosts: ['storage.example.test'] };
  env.STUDIO_ENDPOINTS_FILE = join(checkout, 'deployment.json');
  env.STUDIO_UPDATE_BASE_URL = 'https://updates.example.test/';
  writeFileSync(env.STUDIO_ENDPOINTS_FILE, JSON.stringify(privateHosts));
  const options = { cwd: checkout, env, encoding: 'utf8' };
  execFileSync(process.execPath, ['scripts/build-node.cjs'], options);
  assert.equal(existsSync(stale), false, 'Rebuilds must remove modules from earlier editions');
  assert.equal(readFileSync(devHosts, 'utf8'), saved, 'Packaging must preserve the configured development sites');
  assert.deepEqual(require(join(output, 'node/shared/deployment-hosts.json')), privateHosts);
  const { modelImageLink } = require(join(output, 'node/shared/model-generation.js'));
  const accepts = url => modelImageLink.safeParse({ name: 'reference.png', url }).success;
  assert.ok(accepts('https://storage.example.test/reference.png?signature=example'), 'The configured host accepts HTTPS image links');
  assert.ok(!accepts('https://other.storage.example.test/reference.png'), 'A configured host does not allow other subdomains');
  assert.ok(!accepts('http://storage.example.test/reference.png'), 'The configured host still requires HTTPS');
  assert.ok(existsSync(join(output, 'node/desktop/main.js')));
  const release = require(join(output, 'node/desktop/release.json'));
  const { version } = require('../package.json');
  assert.equal(release.version, version + '-local.20261222.1517');
  assert.equal(installerFilename(release.version, 'mac-arm64'), `PopAct-${release.version}-mac-arm64.dmg`);
  assert.equal(installerFilename(release.version, 'mac-x64'), `PopAct-${release.version}-mac-x64.dmg`);
  assert.equal(installerFilename(release.version, 'win-x64'), `PopAct-${release.version}-win-x64.exe`);
  assert.equal(installerFilename(version + '-20261222.1517', 'mac-arm64'), `PopAct-${version}-mac-arm64.dmg`);
  assert.equal(release.source, 'self-built');
  assert.equal(release.updateBaseUrl, '');
  assert.ok(!existsSync(join(checkout, 'dist/node/desktop')));

  const paths = execFileSync(process.execPath, ['-p', `JSON.stringify([
    require('./rspack.config.cjs')().output.path,
    require('./scripts/asset-worker.config.cjs').output.path
  ])`], options);
  assert.deepEqual(JSON.parse(paths), [join(output, 'renderer'), join(output, 'node/desktop')]);
});
