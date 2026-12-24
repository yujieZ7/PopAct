const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const React = require('react');
const { createRoot } = require('react-dom/client');
const jsx = require('react/jsx-runtime');
const ts = require('typescript');

async function renderSkills(t, bundled = true, fixtures) {
  let skills = fixtures ?? ['first-skill', 'second-skill'].map(name => ({ name, enabled: true, bundled }));
  const saves = new Map();
  const cards = [];
  const rows = new Map();
  const controls = {};
  const clipboard = { writeText: t.mock.fn(async () => {}) };
  const pass = ({ children }) => React.Children.toArray(children);
  const withoutHostNodes = ({ children }) => React.Children.map(children, child => React.isValidElement(child) ? child : null);
  const render = (create, type, props, key) => {
    if (type === 'li') rows.set(key, props);
    return create(typeof type === 'string' ? withoutHostNodes : type, props, key);
  };
  const modules = {
    'react/jsx-runtime': { jsx: render.bind(null, jsx.jsx), jsxs: render.bind(null, jsx.jsxs), Fragment: React.Fragment },
    './language': { useLanguage: () => ({ t: (key, values) =>
      key === 'skills.examplePrompt' ? 'Use ' + values.name + ' for this task.' : values?.name ?? key }) },
    './components/ui/sidebar': { SidebarInset: pass },
    './components/ui/tabs': {
      TabsRoot: props => {
        controls.tabs = props;
        cards.length = 0;
        delete controls.toggle;
        delete controls.remove;
        return pass(props);
      },
      TabsPanel: ({ value, children }) => value === controls.tabs.value ? children : null
    },
    './components/ui/button': { Button: props => {
      if (React.Children.toArray(props.children).includes('skills.addLocal')) controls.add = props;
      if (props['aria-haspopup'] === 'dialog') cards.push(props);
      if (props.children === 'skills.import' || props.children === 'skills.removeSkill') controls.confirm = props;
      if (props.children === 'skills.remove') controls.remove = props;
      if (props.children === 'common.cancel') controls.cancel = props;
      if (React.Children.toArray(props.children).includes('start.copy')) controls.copyPrompt = props;
      return null;
    } },
    './components/ui/switch': { Switch: props => { controls.toggle = props; return null; } },
    './components/ui/dialog': {
      Dialog: props => { controls.dialog = props; return pass(props); },
      DialogContent: pass, DialogIconClose: () => null, DialogDescription: () => null, DialogTitle: () => null, DialogFooter: pass
    },
    './workspace-page-header': {
      WorkspacePageHeader: ({ actions, search, children }) => {
        controls.input = search;
        return React.createElement(React.Fragment, null, actions, children);
      },
      WorkspaceTabs: () => null
    },
    './components/ui/toast': { WindowToast: () => null },
    './components/ui/empty': { Empty: props => { controls.empty = props.title; return null; } },
    'lucide-react': { PuzzleIcon: () => null, MessageSquareQuoteIcon: () => null, PlusIcon: () => null, CopyIcon: () => null },
    'markdown-to-jsx/react': { default: () => null },
    './skill-details.css': {}
  };
  const studio = {
    listSkills: t.mock.fn(async () => skills),
    chooseSkill: t.mock.fn(async () => ({ name: 'new-skill', token: 'token', update: false })),
    installSkill: t.mock.fn(async () => { skills = [...skills, { name: 'new-skill', enabled: true }]; }),
    readSkill: t.mock.fn(async (name, copy) => {
      const skill = skills.find(item => item.name === name && (copy === undefined || Boolean(item.bundled) === (copy === 'bundled')));
      return { name: skill.name, description: skill.description, example: skill.example, instructions: 'instructions' };
    }),
    removeSkill: t.mock.fn(async name => {
      skills = skills.filter(skill => skill.name !== name || skill.bundled);
    }),
    onSkillsChanged: listener => { controls.skillsChanged = listener; return () => {}; },
    setSkillEnabled: t.mock.fn((name, enabled, copy) => new Promise(resolve => {
      saves.set(name, () => {
        skills = skills.map(skill => skill.name === name && Boolean(skill.bundled) === (copy === 'bundled')
          ? { ...skill, enabled } : skill);
        resolve();
      });
    }))
  };
  const window = { studio, setTimeout, clearTimeout, HTMLIFrameElement: class {} };
  function load(fileName) {
    const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
      fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    });
    const exports = {};
    runInNewContext(outputText, { exports, window, navigator: { clipboard }, require: id => modules[id] ?? require(id) });
    return exports;
  }
  const prompts = load(require.resolve('../src/renderer/skill-prompt.ts'));
  modules['./skill-prompt'] = prompts;
  const details = t.mock.fn(load(require.resolve('../src/renderer/skill-details.tsx')).SkillDetails);
  modules['./skill-details'] = { SkillDetails: details };
  const { default: SkillsPage } = load(require.resolve('../src/renderer/skills-panel.tsx'));
  global.window = window;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget() }));
  t.after(async () => {
    try {
      await React.act(() => root.unmount());
    } finally {
      delete global.window;
      delete global.IS_REACT_ACT_ENVIRONMENT;
    }
  });

  await React.act(() => root.render(React.createElement(SkillsPage)));
  if (!bundled) await React.act(() => controls.tabs.onValueChange('local'));
  async function search(value) {
    rows.clear();
    delete controls.add;
    await React.act(() => controls.input.onChange(value));
  }
  async function open(index = 0) {
    await React.act(async () => { cards[index].onClick(); });
  }
  async function close() {
    await React.act(() => controls.dialog.onOpenChange(false));
  }
  const names = () => cards.map(card => card['aria-label']);
  return { names, rows, saves, studio, details, controls, clipboard, search, open, close, prompts };
}

for (const copy of ['bundled', 'imported']) {
  test(copy + ' skill has a full-card details button separate from the controls', async t => {
    const { rows, studio, details, controls } = await renderSkills(t, copy === 'bundled');
    const row = rows.get('second-skill');
    const [button, icon, description, copyButton] = row.children;
    const [heading, caption] = description.props.children;
    const [name, hint] = heading.props.children;
    assert.equal(name.props.children, 'second-skill');
    assert.ok(name.props.className.includes('truncate'));
    assert.equal(hint.props.children, 'skills.clickForDetails');
    assert.equal(hint.props.className, 'workspace-card-hint');
    assert.equal(caption.props.title, undefined);
    assert.equal(controls.toggle, undefined);
    assert.equal(controls.remove, undefined);
    assert.ok(row.className.includes('relative'));
    for (const cls of ['absolute', 'inset-0', 'h-full', 'w-full']) {
      assert.ok(button.props.className.split(' ').includes(cls));
    }
    assert.equal(button.props['aria-label'], 'second-skill');
    assert.ok(icon.props.className.includes('pointer-events-none'));
    assert.ok(description.props.className.includes('pointer-events-none'));
    assert.ok(copyButton.props.className.includes('z-10'));
    await React.act(async () => { button.props.onClick(); });
    assert.deepEqual(Array.from(studio.readSkill.mock.calls[0].arguments), ['second-skill', copy]);
    assert.equal(details.mock.calls.at(-1).arguments[0].skill.name, 'second-skill');
    assert.equal(controls.toggle.checked, true);
    assert.equal(Boolean(controls.remove), copy === 'imported');
  });

  test(copy + ' Skill stays accessible while inactive and can be re-enabled from details', async t => {
    const { open, close, rows, saves, studio, controls } = await renderSkills(t, copy === 'bundled');
    await open();
    await React.act(() => controls.toggle.onCheckedChange(false));
    assert.equal(controls.toggle.disabled, true);
    assert.equal(controls.copyPrompt.disabled, true);
    await React.act(() => saves.get('first-skill')());
    assert.equal(controls.toggle.checked, false);
    await close();
    const row = rows.get('first-skill');
    assert.equal(row['data-inactive'], true);
    assert.equal(row.children[0].props.disabled, false);
    assert.equal(row.children[3].props.disabled, true);
    await open();
    assert.equal(controls.toggle.checked, false);
    await React.act(() => controls.toggle.onCheckedChange(true));
    await React.act(() => saves.get('first-skill')());
    assert.equal(rows.get('first-skill')['data-inactive'], undefined);
    assert.equal(controls.copyPrompt.disabled, false);
    assert.deepEqual(studio.setSkillEnabled.mock.calls.map(call => Array.from(call.arguments)), [
      ['first-skill', false, copy], ['first-skill', true, copy]
    ]);
  });
}

test('saving one Skill leaves another available in details', async t => {
  const { open, close, controls, saves, rows } = await renderSkills(t);
  await open();
  await React.act(() => controls.toggle.onCheckedChange(false));
  assert.equal(controls.toggle.disabled, true);
  await close();
  await open(1);
  assert.equal(controls.toggle.disabled, false);
  await React.act(() => controls.toggle.onCheckedChange(false));
  await React.act(() => saves.get('second-skill')());
  assert.equal(controls.toggle.checked, false);
  await close();
  await open();
  assert.equal(controls.toggle.disabled, true);
  await React.act(() => saves.get('first-skill')());
  assert.equal(controls.toggle.disabled, false);
  assert.equal(controls.toggle.checked, false);
  assert.equal(rows.get('second-skill')['data-inactive'], true);
});

test('global search matches both sources and clearing restores the selected tab', async t => {
  const { search, controls, names, studio } = await renderSkills(t, false, [
    { name: 'orbit', description: 'Camera moves', bundled: true, enabled: true },
    { name: 'my-camera', enabled: true },
    { name: 'other', enabled: true }
  ]);
  assert.equal(controls.tabs.value, 'local');
  await search(' CAMERA ');
  assert.deepEqual(names(), ['orbit', 'my-camera']);
  await search('no-match');
  assert.equal(controls.empty, 'start.noMatch');
  assert.equal(names().length, 0);
  await search('');
  assert.equal(controls.tabs.value, 'local');
  assert.deepEqual(names(), ['my-camera', 'other']);
  assert.equal(studio.listSkills.mock.callCount(), 1);
});

test('automatic Skill updates preserve the global query and previous tab', async t => {
  const { search, controls, studio } = await renderSkills(t, false);
  await search('second');
  await React.act(async () => { controls.skillsChanged(); });
  assert.equal(studio.listSkills.mock.callCount(), 2);
  assert.equal(controls.input.value, 'second');
  await search('');
  assert.equal(controls.tabs.value, 'local');
});

for (const example of ['Please animate this scene.\nKeep the camera still.', undefined, '  ']) {
  test('card and footer both copy the displayed prompt for example ' + JSON.stringify(example), async t => {
    const { rows, clipboard, studio, open, controls, details } = await renderSkills(t, false, [
      { name: 'orbit', enabled: true, example }
    ]);
    const copy = rows.get('orbit').children[3].props;
    assert.equal(copy.children, 'home.quickStartCopy');
    assert.equal(copy.variant, 'secondary');
    assert.equal(copy.disabled, false);
    await React.act(async () => { copy.onClick(); });
    assert.equal(details.mock.callCount(), 0);
    assert.deepEqual(Array.from(studio.readSkill.mock.calls[0].arguments), ['orbit', 'imported']);
    await open();
    await React.act(async () => { controls.copyPrompt.onClick(); });
    assert.equal(studio.readSkill.mock.callCount(), 2);
    const expected = example?.trim() ? example : 'Use orbit for this task.';
    assert.deepEqual(clipboard.writeText.mock.calls.map(call => Array.from(call.arguments)), [[expected], [expected]]);
  });
}

test('featured cases copy complete prompts in order and never copy partial results', async t => {
  const { prompts, clipboard } = await renderSkills(t, true, [
    { name: 'scene', enabled: true, bundled: true, example: 'Build a room.' },
    { name: 'motion', enabled: true, bundled: true }
  ]);
  const translate = (_, { name }) => 'Use ' + name + '.';
  await prompts.copySkillPrompts(['scene', 'motion'], translate);
  assert.equal(clipboard.writeText.mock.calls[0].arguments[0], 'Build a room.\n\nUse motion.');
  await assert.rejects(prompts.copySkillPrompts(['scene', 'missing'], translate));
  assert.equal(clipboard.writeText.mock.callCount(), 1);
});

test('add is available from both tabs and search, then shows the imported Skill', async t => {
  const { controls, search, studio, names } = await renderSkills(t);
  assert.equal(controls.add.disabled, false);
  delete controls.add;
  await React.act(() => controls.tabs.onValueChange('local'));
  assert.equal(controls.add.disabled, false);
  await search('no-match');
  assert.equal(controls.add.disabled, false);
  await React.act(async () => { controls.add.onClick(); });
  assert.equal(studio.installSkill.mock.callCount(), 0);
  await React.act(async () => { controls.confirm.onClick(); });
  assert.equal(studio.installSkill.mock.calls[0].arguments[0], 'token');
  assert.equal(controls.input.value, '');
  assert.equal(controls.tabs.value, 'local');
  assert.ok(names().includes('new-skill'));
});

test('same-named Skills keep separate switches and only the imported copy can be removed', async t => {
  const { controls, search, saves, studio, open, close, names } = await renderSkills(t, true, [
    { name: 'orbit', bundled: true, enabled: true },
    { name: 'orbit', enabled: true }
  ]);
  await search('orbit');
  await open();
  assert.equal(controls.remove, undefined);
  assert.equal(controls.copyPrompt.disabled, true);
  await React.act(() => controls.toggle.onCheckedChange(false));
  assert.equal(studio.setSkillEnabled.mock.calls[0].arguments[2], 'bundled');
  await close();
  await open(1);
  assert.equal(controls.toggle.disabled, false);
  await React.act(() => saves.get('orbit')());
  assert.equal(controls.toggle.checked, true);
  assert.equal(controls.copyPrompt.disabled, false);
  await React.act(() => controls.remove.onClick());
  await React.act(() => controls.cancel.onClick());
  assert.equal(studio.removeSkill.mock.callCount(), 0);
  assert.equal(controls.toggle.checked, true);
  await React.act(() => controls.remove.onClick());
  await React.act(async () => { controls.confirm.onClick(); });
  assert.equal(studio.removeSkill.mock.callCount(), 1);
  assert.deepEqual(names(), ['orbit']);
  await open();
  assert.equal(controls.remove, undefined);
  assert.equal(controls.toggle.checked, false);
});
