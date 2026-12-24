const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const renderer = path.join(root, 'src/renderer');
let temp;
let output;
before(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'studio-i18n-'));
  output = path.join(temp, 'renderer');
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--strict', '--target', 'ES2022',
    '--module', 'commonjs', '--resolveJsonModule', '--esModuleInterop', '--skipLibCheck', '--rootDir', 'src', '--outDir', temp,
    'src/renderer/asset-library.ts', 'src/renderer/project-display.ts', 'src/renderer/codex-launch-message.ts',
    'src/renderer/agent-connection-prompt.ts'], { cwd: root });
});
after(() => rmSync(temp, { recursive: true, force: true }));

function openStudio(t, system, preference) {
  const stored = new Map([['studio.language', preference]]);
  t.mock.getter(navigator, 'language', () => system);
  t.mock.getter(navigator, 'languages', () => [system]);
  const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const originalStorage = Object.getOwnPropertyDescriptor(global, 'localStorage');
  Object.defineProperty(global, 'localStorage', { value: storage, configurable: true });
  global.document = { documentElement: {} };
  t.after(() => {
    if (originalStorage) Object.defineProperty(global, 'localStorage', originalStorage);
    else delete global.localStorage;
    delete global.document;
  });
  const file = require.resolve(path.join(output, 'i18n/locale'));
  delete require.cache[file];
  return { ...require(file), stored };
}

test('Codex launch messages prompt installation only for a missing desktop and display the reported cause', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { t: translate } = studio.getLanguageSnapshot();
  const { codexLaunchMessage } = require(path.join(output, 'codex-launch-message'));
  const format = (reason, detail) => codexLaunchMessage({ phase: 'error', reason, detail }, translate);
  assert.match(format('notInstalled'), /请先安装/);
  for (const reason of ['desktop', 'config', 'thread', 'studio']) {
    const message = format(reason, 'access denied (EACCES)');
    assert.match(message, /access denied \(EACCES\)/, reason);
    assert.doesNotMatch(message, /安装/, reason);
  }
});

test('every home connection prompt verifies Studio before starting a reference-image project', async t => {
  const studio = openStudio(t, 'en', null);
  const config = JSON.stringify({ popact: { command: '/Studio', args: ['mcp.js'], env: {} } });
  for (const language of Object.keys(studio.languages)) {
    studio.stored.set('studio.language', language);
    await studio.initializeLanguage();
    const prompt = studio.getLanguageSnapshot().t('home.connectionPrompt', { config });
    assert.ok(prompt.includes(config), language);
    assert.match(prompt, /popact/, language);
    assert.match(prompt, /open_popact.*list_projects.*create_project.*update_scene/s, language);
    assert.ok(prompt.includes('generating: true'), language);
  }
});

test('every project connection prompt uses the configured MCP to read the selected project', async t => {
  const studio = openStudio(t, 'en', null);
  const { agentConnectionPrompt } = require(path.join(output, 'agent-connection-prompt'));
  const connection = { command: '/Studio', args: ['mcp.js'], env: { STUDIO_USER_DATA: '/studio/profile' } };
  const config = JSON.stringify({ popact: connection }, null, 2);
  const projectId = 'project-123';
  for (const language of Object.keys(studio.languages)) {
    studio.stored.set('studio.language', language);
    await studio.initializeLanguage();
    const { t: translate } = studio.getLanguageSnapshot();
    const projectPrompt = translate('agent.projectConnectionTarget', { projectId });
    const prompt = agentConnectionPrompt(translate, connection, projectId);
    assert.equal(prompt, translate('agent.projectConnectionPrompt', { config, projectPrompt }), language);
    assert.ok(prompt.includes(config), language);
    assert.ok(prompt.endsWith(projectPrompt), language);
    assert.ok(projectPrompt.includes('get_active_scene'), language);
    assert.ok(projectPrompt.includes(JSON.stringify({ projectId })), language);
    assert.ok(prompt.includes('workbuddy_request_mcp_connection'), language);
    assert.doesNotMatch(prompt, /open_popact|open_project|create_project|list_projects/, language);
  }
});

test('quick-start drafts use the saved language for both the connection instructions and example', async t => {
  const studio = openStudio(t, 'en', null);
  const responseLanguages = { 'zh-CN': '中文', en: 'English', ja: '日本語', ko: '한국어', es: 'español' };
  for (const [language, responseLanguage] of Object.entries(responseLanguages)) {
    studio.stored.set('studio.language', language);
    await studio.initializeLanguage();
    const { t: translate } = studio.getLanguageSnapshot();
    const example = translate('home.cityExample');
    for (const key of ['home.codexExamplePrompt', 'home.claudeExamplePrompt', 'home.workBuddyExamplePrompt']) {
      const prompt = translate(key, { example });
      assert.ok(prompt.endsWith(example), language + ' ' + key);
      assert.ok(prompt.includes(responseLanguage), language + ' ' + key);
      assert.match(prompt, /list_projects/, language + ' ' + key);
    }
    assert.match(translate('home.codexExamplePrompt', { example }), /launchId=\{launchId\}/, language);
    assert.match(translate('home.claudeExamplePrompt', { example }), /open_popact.*list_projects/, language);
    assert.match(translate('home.workBuddyExamplePrompt', { example }), /workbuddy_request_mcp_connection.*\{"servers":\["popact"\]\}/, language);
    assert.match(translate('home.codexExampleSetup'), /stdio/, language);
  }
});

test('project update labels show local calendar dates for other days and include the year across years', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { projectUpdateLabel } = require(path.join(output, 'project-display'));
  const { language, t: translate } = studio.getLanguageSnapshot();
  const now = new Date(2026, 10, 27, 10, 5);
  const label = (date, reference = now) => projectUpdateLabel(date.getTime(), reference, language, translate);
  assert.equal(label(now), '0分钟前·更新');
  assert.equal(label(new Date(2026, 10, 27, 9, 5, 1)), '59分钟前·更新');
  assert.equal(label(new Date(2026, 10, 27, 9, 5)), '09:05·更新');
  assert.equal(label(new Date(2026, 10, 2, 9, 5)), '11月2日 09:05·更新');
  assert.equal(label(new Date(2026, 0, 27, 9, 5)), '1月27日 09:05·更新');
  assert.equal(label(new Date(2025, 10, 27, 9, 5)), '2025年11月27日 09:05·更新');
  assert.equal(label(new Date(2026, 10, 26, 23, 55), new Date(2026, 10, 27, 0, 5)), '11月26日 23:55·更新');
  assert.equal(label(new Date(2025, 11, 31, 23, 55), new Date(2026, 0, 1, 0, 5)), '2025年12月31日 23:55·更新');
});

test('asset cards use project time formatting and label the date by how the asset entered the library', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { assetSavedLabel } = require(path.join(output, 'asset-library'));
  const { language, t: translate } = studio.getLanguageSnapshot();
  const saved = new Date(2026, 10, 27, 9, 5);
  const upload = { id: 'uploaded-model', savedAt: saved.toISOString() };
  const recent = new Date(2026, 10, 27, 10, 4);
  const later = new Date(2026, 10, 27, 10, 5);
  assert.equal(assetSavedLabel(upload, recent, language, translate), '59分钟前·上传');
  assert.equal(assetSavedLabel(upload, later, language, translate), '09:05·上传');
  assert.equal(assetSavedLabel({ ...upload, source: 'scene' }, recent, language, translate), '59分钟前·入库');
  assert.equal(assetSavedLabel({ ...upload, generation: { id: 'task' } }, later, language, translate), '09:05·入库');
  assert.equal(assetSavedLabel({ ...upload, id: 'model-tripo-t-1' }, new Date(2026, 11, 1), language, translate), '11月27日 09:05·入库');
});

test('gallery dates use the shared card format without asset or project action labels', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { cardTimeLabel } = require(path.join(output, 'card-time'));
  const { language, t: translate } = studio.getLanguageSnapshot();
  const now = new Date(2026, 10, 27, 10, 5);
  const label = date => cardTimeLabel(date.getTime(), now, language, translate, { minutesAgo: 'gallery.minutesAgo' });
  assert.equal(label(new Date(2026, 10, 27, 10, 2)), '3分钟前');
  assert.equal(label(new Date(2026, 10, 27, 9, 5)), '09:05');
  assert.equal(label(new Date(2026, 10, 26, 9, 5)), '11月26日 09:05');
  assert.equal(label(new Date(2025, 10, 27, 9, 5)), '2025年11月27日 09:05');
});

test('startup uses English for missing or invalid preferences and honors saved languages', async t => {
  for (const [system, saved, expected] of [
    ['zh-CN', null, 'en'], ['ja-JP', null, 'en'], ['es-MX', 'obsolete', 'en'], ['en-US', 'ko', 'ko']
  ]) {
    await t.test(system + ' / ' + saved, async t => {
      const studio = openStudio(t, system, saved);
      await studio.initializeLanguage();
      const { language, t: translate } = studio.getLanguageSnapshot();
      assert.equal(language, expected);
      assert.equal(document.documentElement.lang, expected);
      if (expected === 'en') assert.equal(translate('projects.search'), 'Search projects');
      assert.equal(studio.stored.get('studio.language'), saved);
    });
  }
});

test('unavailable chunk falls back to English, retries and cannot undo a newer selection', async t => {
  const studio = openStudio(t, 'ja-JP', 'ja');
  const japanese = require.resolve(path.join(output, 'i18n/dict/ja'));
  // A previous language selection may have already loaded this simulated chunk.
  delete require.cache[japanese];
  renameSync(japanese, japanese + '.offline');
  try {
    await studio.initializeLanguage();
    assert.equal(studio.getLanguageSnapshot().t('projects.search'), 'Search projects');
  } finally {
    renameSync(japanese + '.offline', japanese);
  }
  const { setLanguage } = studio.getLanguageSnapshot();
  const notify = t.mock.fn();
  const unsubscribe = studio.subscribeLanguage(notify);
  setLanguage('ja');
  setLanguage('zh-CN');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(studio.getLanguageSnapshot().t('projects.search'), '搜索项目');
  setLanguage('ja');
  assert.equal(studio.getLanguageSnapshot().t('projects.search'), 'プロジェクトを検索');
  assert.equal(studio.stored.get('studio.language'), 'ja');
  assert.equal(document.documentElement.lang, 'ja');
  assert.ok(notify.mock.callCount() > 0);
  unsubscribe();
});

test('a missing message with interpolation parameters falls back to its key', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { t: translate } = studio.getLanguageSnapshot();
  assert.equal(translate('home.missingPrompt', { url: 'https://example.com' }), 'home.missingPrompt');
});

test('the mesh ID label resolves its message key before and after language loading', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  const label = () => studio.getLanguageSnapshot().t('assets.meshId');
  await studio.initializeLanguage();
  assert.equal(label(), '网格 ID');
  for (const [language, expected] of [
    ['en', 'Mesh ID'], ['ja', 'メッシュ ID'], ['ko', '메시 ID'], ['es', 'ID de malla'], ['zh-CN', '网格 ID']
  ]) {
    studio.stored.set('studio.language', language);
    await studio.initializeLanguage();
    assert.equal(label(), expected, language);
  }
});

test('local asset catalogs start empty and preserve existing upload names', async t => {
  const studio = openStudio(t, 'en-US', null);
  await studio.initializeLanguage();
  const { t: translate } = studio.getLanguageSnapshot();
  assert.equal(translate('projects.partCount', { count: 0 }), 'Parts: 0 · Local project');
  const { readLocalAssets } = require(path.join(output, 'asset-library'));
  assert.deepEqual(readLocalAssets(), []);
  const upload = { id: 'uploaded-vase', name: '陶瓷花瓶', description: 'vase.glb',
    format: 'Mesh', color: 'blue', savedAt: new Date().toISOString() };
  studio.stored.set('studio.assets.local.v1', JSON.stringify([upload]));
  assert.deepEqual(readLocalAssets(), [upload]);
});

test('asset sources distinguish uploads, current providers and legacy generation IDs', async t => {
  const studio = openStudio(t, 'zh-CN', 'zh-CN');
  await studio.initializeLanguage();
  const { assetSourceLabel } = require(path.join(output, 'asset-library'));
  const source = (id, generation, library = 'local') => assetSourceLabel(id, generation, library, studio.getLanguageSnapshot().t);
  assert.equal(source('uuid'), '来自本机文件');
  assert.equal(source('public-id', undefined, 'public'), 'LuxReal 公库');
  assert.equal(source('model-custom-t-1', { id: 'custom-t-1', provider: 'custom-model' }), 'custom-model 生成');
  assert.equal(source('model-tripo-t-1'), 'Tripo 生成');
  assert.equal(source('g1-' + 'a'.repeat(64)), 'Lux3D 生成');
  assert.equal(source('uuid', { id: 'fal-t-1' }), 'Fal.ai 生成');
  assert.equal(source('uuid', { id: 'unknown-task' }), '模型生成');
});

test('demo project titles and format labels translate independently of user names and format IDs', async t => {
  const studio = openStudio(t, 'ja-JP', 'ja');
  await studio.initializeLanguage();
  const { t: translate } = studio.getLanguageSnapshot();
  const { projectDisplayName } = require(path.join(output, 'project-display'));
  const { assetFormatLabel } = require(path.join(output, 'asset-library'));
  const demo = { projectId: 'product-demo', name: '桌面音箱' };
  assert.equal(projectDisplayName(demo, translate), 'デスクトップスピーカー');
  assert.equal(projectDisplayName({ ...demo, projectId: 'custom' }, translate), demo.name);
  assert.equal(projectDisplayName({ ...demo, name: 'My speaker' }, translate), 'My speaker');
  const renamed = { projectId: 'popact-example-retro-radio', name: 'My Retro Radio edit' };
  assert.equal(projectDisplayName(renamed, translate), renamed.name);
  assert.equal(assetFormatLabel('Mesh', translate), 'メッシュ');
  assert.equal(assetFormatLabel('3DGS', translate), '3DGS');
  assert.equal(translate('api.editNamed', { name: '3D' }), '3Dを編集');
});

test('all languages use the same stable message keys and preserve Chinese placeholders', () => {
  const tokens = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  const chinese = require(path.join(output, 'i18n/dict/zh-CN')).default;
  const keys = Object.keys(chinese).sort();
  for (const key of keys) assert.match(key, /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/);
  for (const file of readdirSync(path.join(output, 'i18n/dict'))) {
    const dictionary = require(path.join(output, 'i18n/dict', file)).default;
    assert.deepEqual(Object.keys(dictionary).sort(), keys, file);
    for (const [key, translation] of Object.entries(dictionary)) {
      assert.ok(translation.trim(), file + ' / ' + key);
      assert.deepEqual(tokens(translation), tokens(chinese[key]), file + ' / ' + key);
    }
  }
});

test('visible JSX text and accessible labels use the dictionary', () => {
  const issues = [];
  const brands = new Set(['PopAct', 'Aholo3D']);
  const attributes = new Set(['alt', 'aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title']);
  for (const file of readdirSync(renderer, { recursive: true }).filter(file => file.endsWith('.tsx'))) {
    const source = ts.createSourceFile(file, readFileSync(path.join(renderer, file), 'utf8'),
      ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function checkText(node) {
      if (!node) return;
      if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        const text = node.text.trim();
        if (/\p{L}/u.test(text) && !brands.has(text)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          issues.push(file + ':' + (line + 1) + ' ' + text);
        }
      } else if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) {
        checkText(node.expression);
      } else if (ts.isConditionalExpression(node)) {
        checkText(node.whenTrue);
        checkText(node.whenFalse);
      } else if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(operator)) {
          checkText(node.left);
          checkText(node.right);
        } else if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
          checkText(node.right);
        }
      } else if (ts.isTemplateExpression(node)) {
        checkText(node.head);
        for (const span of node.templateSpans) {
          checkText(span.expression);
          checkText(span.literal);
        }
      }
    }
    function visit(node) {
      if (ts.isJsxAttribute(node) && attributes.has(node.name.getText(source))) checkText(node.initializer);
      if (ts.isJsxText(node) || (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent))) checkText(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(issues, []);
});
