const { createHash, randomUUID } = require('node:crypto');
const { constants, createReadStream } = require('node:fs');
const { copyFile, mkdir, rename, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

function updateBaseUrl(value) {
  if (!value) return '';
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('STUDIO_UPDATE_BASE_URL must be a public HTTPS directory without credentials or a query string.');
  }
  return url.href.endsWith('/') ? url.href : url.href + '/';
}

function packageRelease(official, feed) {
  if (!official) return { source: 'self-built', updateBaseUrl: '' };
  if (!feed) throw new Error('Official releases require STUDIO_UPDATE_BASE_URL.');
  return { source: 'official', updateBaseUrl: updateBaseUrl(feed) };
}

const targets = { 'win-x64': 'exe', 'mac-arm64': 'dmg', 'mac-x64': 'dmg' };

function isLocalRelease(version) {
  return /^\d+\.\d+\.\d+-local\.\d{8}\.\d{4}$/.test(version);
}

function installerFilename(version, target) {
  const platform = target.replace(/^beta-/, '');
  const local = isLocalRelease(version);
  if (!Object.hasOwn(targets, platform) || (!local && !/^\d+\.\d+\.\d+(?:-\d{8}\.\d{4})?$/.test(version))) {
    throw new Error('Invalid release version or target');
  }
  const fileVersion = local ? version : version.split('-')[0];
  return 'PopAct-' + fileVersion + '-' + target + '.' + targets[platform];
}

async function prepareUpdate(directory, version, target, publishManifest = true) {
  const filename = installerFilename(version, target);
  const feed = join(directory, 'updates');
  const releaseDir = join(feed, version);
  await mkdir(releaseDir, { recursive: true });
  const artifact = join(releaseDir, filename);
  const temporary = artifact + '.' + randomUUID();
  const manifest = join(feed, target + '.json');
  const temporaryManifest = manifest + '.' + randomUUID();
  try {
    await copyFile(join(directory, filename), temporary, constants.COPYFILE_FICLONE);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(temporary)) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (!size) throw new Error('Empty installer');
    await rename(temporary, artifact);
    if (publishManifest && !isLocalRelease(version)) {
      await writeFile(temporaryManifest, JSON.stringify({ edition: 'open-source', version, size, sha256: hash.digest('hex') }) + '\n');
      await rename(temporaryManifest, manifest);
    }
  } finally {
    await Promise.all([temporary, temporaryManifest].map(path => rm(path, { force: true })));
  }
}

async function main() {
  const [, , target, directory = 'dist/release'] = process.argv;
  const { inspectInstaller } = require('./inspect-release-installer.cjs');
  const { release } = await inspectInstaller(directory, undefined, target);
  installerFilename(release.version, target);
  if (release.source !== 'official' || !release.updateBaseUrl) {
    console.warn('Only official installers can publish an update.');
    return;
  }
  const { verifyReleaseSources } = require('./verify-release-sources.cjs');
  await verifyReleaseSources(join(directory, 'updates', release.version), directory, [target]);
  await prepareUpdate(directory, release.version, target);
}

module.exports = { targets, installerFilename, prepareUpdate, updateBaseUrl, packageRelease };

if (require.main === module) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
