const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { installExampleProjects } = require('../dist/node/desktop/example-projects');
const { Workspace } = require('../dist/node/runtime/workspace');

test('the bundled examples open from the project list and are installed only once per profile', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'popact-examples-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function launch(locale) {
    await installExampleProjects(directory, locale);
    const workspace = new Workspace(directory, undefined, () => {});
    await workspace.init();
    return workspace;
  }

  const workspace = await launch('zh-CN');
  assert.equal(await workspace.active(), null);
  const entries = (await workspace.listSummaries()).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(entries.map(project => project.name), [
    '示例项目 · Game Controller – Exploded View',
    '示例项目 · Retro Radio – Into the Woods'
  ]);
  const expectedResources = [14, 0];
  for (const [index, example] of entries.entries()) {
    const project = await workspace.open(example.projectId);
    assert.ok(project.cinematography.shots.length > 0, example.name);
    const resources = project.assetResources ?? [];
    assert.equal(resources.length, expectedResources[index], example.name);
    for (const resource of resources) {
      const bytes = await workspace.readProjectResource(project.projectId, resource.resourceId);
      assert.equal(bytes.length, resource.byteLength, example.name);
    }
  }

  await workspace.renameProject(entries[1].projectId, 'My Retro Radio edit');
  await workspace.deleteProject(entries[0].projectId);
  const reopened = await launch();
  assert.deepEqual((await reopened.listSummaries()).map(project => project.name), ['My Retro Radio edit']);
});
