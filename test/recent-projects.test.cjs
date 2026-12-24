const { test } = require('node:test');
const assert = require('node:assert/strict');
const { homeRecentProjects, recentProjects } = require('../dist/node/shared/recent-projects');

test('recent projects keep their saved order and include newly created projects first', () => {
  const projects = [1, 5, 2, 6, 3, 4].map(updatedAt => ({ projectId: String(updatedAt), updatedAt }));
  const ids = lastUsed => recentProjects(projects, lastUsed).map(project => project.projectId);
  const visits = new Map();
  assert.deepEqual(ids(visits), ['6', '5', '4', '3', '2']);
  visits.set('3', 10);
  visits.set('1', 11);
  assert.deepEqual(ids(visits), ['1', '3', '6', '5', '4']);
  assert.deepEqual(ids(new Map(visits)), ['1', '3', '6', '5', '4']);
  assert.deepEqual(projects.map(project => project.projectId), ['1', '5', '2', '6', '3', '4']);
  projects.push({ projectId: '7', updatedAt: 7 });
  visits.set('7', 12);
  assert.deepEqual(ids(visits), ['7', '1', '3', '6', '5']);
});

test('home fills one grid row with at least three recent projects without changing the sidebar', () => {
  const projects = ['a', 'b', 'c', 'd', 'e'].map((projectId, updatedAt) => ({ projectId, updatedAt }));
  const recent = recentProjects(projects, new Map([['a', 10], ['b', 12]]));
  const ids = columns => homeRecentProjects(recent, columns).map(p => p.projectId);
  assert.deepEqual(ids(4), ['b', 'a', 'e', 'd']);
  for (const columns of [1, 2, 3]) assert.deepEqual(ids(columns), ['b', 'a', 'e']);
  assert.deepEqual(ids(5), ['b', 'a', 'e', 'd', 'c']);
  assert.equal(recent.length, 5);
  assert.deepEqual(homeRecentProjects([], 4), []);
  assert.deepEqual(homeRecentProjects(recent.slice(0, 2), 4), recent.slice(0, 2));
});

test('home ranks preinstalled and manually created projects together without reserving any slots', () => {
  const radio = { projectId: 'popact-example-retro-radio', updatedAt: 1 };
  const controller = { projectId: 'popact-example-game-controller', updatedAt: 2 };
  const a = { projectId: 'a', updatedAt: 3 };
  const b = { projectId: 'b', updatedAt: 4 };
  const c = { projectId: 'c', updatedAt: 5 };
  const home = (projects, visits = []) => homeRecentProjects(recentProjects(projects, new Map(visits)), 3);
  assert.deepEqual(home([radio, controller]), [controller, radio]);
  assert.deepEqual(home([radio, controller, a, b, c]), [c, b, a]);
  assert.deepEqual(home([radio, controller, a, b, c], [[radio.projectId, 6], ['a', 7], [controller.projectId, 8]]),
    [controller, a, radio]);
});
