const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const day = 86400000;
const now = Date.UTC(2026, 11, 21, 12);
const project = (projectId, revision = 1) => ({ projectId, revision });
const completed = id => ({ id, projectId: 'mine', state: 'completed' });
const projects = ['first', 'second', 'third'].map(id => project(id));

function compile(name) {
  const fileName = require.resolve('../src/renderer/' + name);
  return ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
}

const code = compile('star-invitation.ts');
function start(settings = new Map(), openGitHub = async () => {}, environment = {}) {
  const exports = {};
  const prefs = {
    readPreference: key => settings.get(key) ?? null,
    savePreference: (key, value) => Boolean(settings.set(key, value))
  };
  runInNewContext(code, { exports, window: { studio: { openGitHub } }, AbortController, ...environment,
    require: id => { assert.equal(id, './lib/preferences'); return prefs; } });
  return exports;
}

test('count different successful video exports only, including across restarts', () => {
  const store = new Map();
  const first = start(store);
  first.recordExport(completed('one'));
  const second = start(store);
  second.recordExport(completed('one'));
  for (const state of ['rendering', 'cancelled', 'failed']) second.recordExport({ ...completed(state), state });
  second.recordExport({ ...completed('check'), verification: true });
  assert.equal(second.invitationDue(now), false);
  second.recordExport({ ...completed('example'), projectId: 'popact-example-retro-radio' });
  assert.equal(second.invitationDue(now), true);
});

test('three distinct projects count including preinstalled projects, excluding duplicate revisions', () => {
  const invite = start();
  invite.recordProjects([project('popact-example-retro-radio'), projects[0]]);
  invite.recordProjects([project('first', 8)]);
  assert.equal(invite.invitationDue(now), false);
  invite.recordProjects([projects[2]]);
  assert.equal(invite.invitationDue(now), true);
});

test('five distinct local active dates require at least one project', () => {
  const invite = start();
  for (let i = 0; i < 4; i++) {
    invite.recordActiveDay(new Date(2026, 11, 1 + i * 2, 10));
    invite.recordActiveDay(new Date(2026, 11, 1 + i * 2, 23));
  }
  const withProject = start();
  withProject.recordProjects([projects[0]]);
  for (let i = 0; i < 5; i++) withProject.recordActiveDay(new Date(2026, 11, 1));
  assert.equal(withProject.invitationDue(now), false);
  invite.recordActiveDay(new Date(2026, 11, 20));
  assert.equal(invite.invitationDue(now), false);
  invite.recordProjects([project('popact-example-game-controller')]);
  assert.equal(invite.invitationDue(now), true);
});

test('a second invitation requires both 14 days since dismissal and fresh creative work', () => {
  const store = new Map();
  const invite = start(store);
  invite.recordProjects(projects);
  assert.equal(invite.claimInvitation(now), true);
  invite.dismissInvitation(now + 5000);
  const reopened = start(store);
  reopened.recordProjects(projects);
  reopened.recordProjects(projects, projects);
  reopened.recordActiveDay(new Date(now + 15 * day));
  assert.equal(reopened.claimInvitation(now + 15 * day), false);
  reopened.recordProjects([project('popact-example-retro-radio', 2)], [project('popact-example-retro-radio')]);
  assert.equal(reopened.claimInvitation(now + 14 * day + 4999), false);
  assert.equal(reopened.claimInvitation(now + 14 * day + 5000), true);
  reopened.dismissInvitation(now + 15 * day);
  const last = start(store);
  last.recordProjects([...projects, project('fourth')], projects);
  last.recordExport(completed('another'));
  assert.equal(last.invitationFinished(), true);
  assert.equal(last.claimInvitation(now + 90 * day), false);
});

test('quitting with a dialog open still consumes the impression; creation and export each qualify', () => {
  for (const create of [i => i.recordProjects([project('fourth')], projects), i => i.recordExport(completed('new'))]) {
    const store = new Map();
    const invite = start(store);
    invite.recordProjects(projects);
    assert.equal(invite.claimInvitation(now), true);
    const reopened = start(store);
    create(reopened);
    assert.equal(reopened.claimInvitation(now + 13 * day), false);
    assert.equal(reopened.claimInvitation(now + 14 * day), true);
    assert.equal(start(store).invitationFinished(), true);
  }
});

test('successful GitHub visits suppress reminders permanently, failures allow retry', async () => {
  const store = new Map();
  const failed = start(store, async () => { throw new Error('offline'); });
  failed.recordProjects(projects);
  await assert.rejects(failed.visitGitHub(), /offline/);
  assert.equal(failed.invitationDue(now), true);
  const visit = start(store);
  await visit.visitGitHub();
  const reopened = start(store);
  reopened.recordProjects(projects);
  assert.equal(reopened.invitationFinished(), true);
  assert.equal(reopened.claimInvitation(now + 90 * day), false);
});

test('no prompt without reliable local persistence', () => {
  const invite = start({ get: () => null, set: () => false });
  invite.recordProjects(projects);
  assert.equal(invite.claimInvitation(now), false);
  assert.equal(start({ get: () => '{' }).invitationDue(now), false);
});

test('only a quiet, focused home arrival can consume an invitation', () => {
  const window = new EventTarget();
  let pending;
  window.setTimeout = (fn, ms) => { assert.equal(ms, 900); pending = fn; return 1; };
  window.clearTimeout = () => { pending = undefined; };
  const document = { hidden: false, hasFocus: () => true, querySelector: () => null };
  const invite = start(new Map(), undefined, { window, document });
  let shows = 0;
  const arrive = () => invite.scheduleInvitation(() => shows++);
  arrive();
  invite.recordProjects(projects);
  assert.equal(pending, undefined, 'meeting a threshold while already home should wait for the next arrival');
  const leave = arrive();
  leave();
  assert.equal(pending, undefined);
  for (const type of ['pointerdown', 'keydown', 'wheel', 'blur']) {
    arrive();
    window.dispatchEvent(new Event(type));
    assert.equal(pending, undefined);
  }
  for (const block of [{ hidden: true }, { hasFocus: () => false }, { querySelector: () => ({}) }]) {
    const original = { ...document };
    arrive();
    Object.assign(document, block);
    pending();
    Object.assign(document, original);
  }
  assert.equal(shows, 0);
  assert.equal(invite.invitationDue(), true);
  arrive();
  pending();
  assert.equal(shows, 1);
  assert.equal(invite.invitationDue(), false);
});
