const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function start() {
  const fileName = require.resolve('../src/renderer/pro-render-promo.ts');
  const code = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const exports = {};
  runInNewContext(code, { exports });
  return exports;
}

test('the Pro render promo stays hidden after close for the rest of the client session', () => {
  const promo = start();
  assert.equal(promo.isProRenderPromoDismissed(), false);
  promo.dismissProRenderPromo();
  assert.equal(promo.isProRenderPromoDismissed(), true);
  promo.dismissProRenderPromo();
  assert.equal(promo.isProRenderPromoDismissed(), true);
});

test('reloading the promo module starts with the card visible again', () => {
  const first = start();
  first.dismissProRenderPromo();
  const next = start();
  assert.equal(next.isProRenderPromoDismissed(), false);
});
