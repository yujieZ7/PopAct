const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { studioSourceRecord } = require('./source-integrity.cjs');
const { verifyReleaseSources } = require('./verify-release-sources.cjs');
const { parseArgs } = require('node:util');
const { targets, installerFilename, prepareUpdate, packageRelease } = require('./update-feed.cjs');

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { env: { type: 'string', default: 'prod' }, official: { type: 'boolean', default: false } }
});
const [requestedTarget] = positionals;
if (positionals.length > 1 || (requestedTarget !== undefined && !Object.hasOwn(targets, requestedTarget))) {
  throw new Error('Expected win-x64, mac-x64 or mac-arm64');
}
if (values.env !== 'prod') throw new Error('Expected --env prod');

const platforms = requestedTarget ? [requestedTarget] : Object.keys(targets);
if (process.platform !== 'darwin' && platforms.some(target => target.startsWith('mac-'))) {
  throw new Error('Run macOS packaging on a Mac with Xcode Command Line Tools. To build only Windows, use npm run package:win:x64.');
}
const output = resolve('dist/release');

async function main() {
  const distribution = packageRelease(values.official, process.env.STUDIO_UPDATE_BASE_URL);
  console.log('Packaging ' + platforms.join(', ') + ' for PROD');
  const source = await studioSourceRecord(resolve('src'));
  const buildRoot = resolve('dist/package-builds');
  mkdirSync(buildRoot, { recursive: true });
  const buildDir = mkdtempSync(join(buildRoot, 'prod-'));
  let release;
  try {
    execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
      stdio: 'inherit', env: { ...process.env, STUDIO_PACKAGE_CHANNEL: 'prod',
        STUDIO_PACKAGE_BUILD_DIR: buildDir, STUDIO_PACKAGE_SOURCE: distribution.source }
    });
    const manifest = join(buildDir, 'node/desktop/release.json');
    release = { ...require(manifest), ...distribution };
    writeFileSync(manifest, JSON.stringify(release));
    for (const target of platforms) {
      const installer = target === 'win-x64' ? 'nsis' : 'dmg';
      const filename = installerFilename(release.version, target);
      execFileSync(process.execPath, [resolve('scripts/package-target.cjs'), target, output, buildDir,
        '-c.' + installer + '.artifactName=' + filename], { stdio: 'inherit' });
    }
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
  await verifyReleaseSources(resolve(output, 'updates', release.version), output, platforms, source);
  for (const target of platforms) {
    await prepareUpdate(output, release.version, target, release.source === 'official');
  }
  console.log('Packaged ' + release.version + ' in ' + output);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
