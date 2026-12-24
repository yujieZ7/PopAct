const { execFileSync } = require('node:child_process');
const { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const { buildDirectory } = require('./build-directory.cjs');
const { deploymentHostsFile } = require('./deployment-hosts.cjs');
const { isGeneratedSourceEntry } = require('./source-integrity.cjs');

const nodeOutput = join(buildDirectory(), 'node');

// Deleted source modules must also disappear from incremental desktop builds.
rmSync(nodeOutput, { recursive: true, force: true });
require('./check-public-distribution.cjs').checkPublicTree('src');

execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.node.json', '--outDir', nodeOutput],
  { stdio: 'inherit' });

copyFileSync(deploymentHostsFile(), join(nodeOutput, 'shared/deployment-hosts.json'));

copyFileSync('src/runtime/template-camera.py', join(nodeOutput, 'runtime/template-camera.py'));
require('./build-window-layout.cjs');
mkdirSync(join(nodeOutput, 'exports/blender'), { recursive: true });
copyFileSync('src/exports/blender/write_project.py', join(nodeOutput, 'exports/blender/write_project.py'));
mkdirSync(join(nodeOutput, 'runtime/examples'), { recursive: true });
copyFileSync('src/runtime/examples/smsl-panel.py', join(nodeOutput, 'runtime/examples/smsl-panel.py'));
copyFileSync('src/runtime/examples/dji-upper-shell.py', join(nodeOutput, 'runtime/examples/dji-upper-shell.py'));
const exampleProjectsOutput = join(nodeOutput, 'desktop/example-projects');
rmSync(exampleProjectsOutput, { recursive: true, force: true });
cpSync('src/desktop/example-projects', exampleProjectsOutput, { recursive: true });
const { stageFFmpeg } = require('./ffmpeg/stage.cjs');
if (process.platform === 'darwin' || process.platform === 'win32') {
  const os = process.platform === 'darwin' ? 'mac' : 'win';
  stageFFmpeg(os + '-' + process.arch, join(nodeOutput, 'desktop/ffmpeg'), false);
}
for (const name of require('../src/shared/bundled-skills.json')) {
  cpSync(join('src/skills', name), join(nodeOutput, 'skills', name), {
    recursive: true,
    filter: source => !isGeneratedSourceEntry(basename(source))
  });
}
// All installers in a release share the same build ID.
const now = new Date();
const two = value => String(value).padStart(2, '0');
const build = process.env.STUDIO_BUILD_ID ?? (
  now.getFullYear() + two(now.getMonth() + 1) + two(now.getDate()) + '.' + two(now.getHours()) + two(now.getMinutes())
);
if (!/^\d{8}\.\d{4}$/.test(build)) throw new Error('Expected STUDIO_BUILD_ID in YYYYMMDD.HHmm format');
const local = process.env.STUDIO_PACKAGE_SOURCE === 'self-built';
const version = require('../package.json').version + '-' + (local ? 'local.' : '') + build;
writeFileSync(join(nodeOutput, 'desktop/release.json'), JSON.stringify({ version, source: 'self-built', updateBaseUrl: '' }));
if (process.platform === 'darwin') {
  execFileSync('xcrun', ['clang', '-arch', 'arm64', '-arch', 'x86_64',
    '-mmacosx-version-min=12.0', 'src/desktop/swap-app.c', '-o', join(nodeOutput, 'desktop/swap-app')]);
}
