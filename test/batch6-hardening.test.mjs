import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

async function loadModule(rel) {
  const ns = await import(new URL(rel, import.meta.url));
  return ns.default ?? ns;
}

const M = await loadModule('../src/dsp.mjs');

function cellValue(s) {
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s;
}

test('batch6 csv escaping neutralizes hidden formula prefixes', () => {
  const fn = M.csvField;
  for (const hostile of ['=1', ' =1', '\u200b=1', '\ufeff=1', '\u00a0=1', '\t=1', '\t123', '\r=1', '+cmd', '@SUM(1)', '  -42x']) {
    assert.equal(cellValue(fn(hostile)).startsWith("'"), true, JSON.stringify(hostile));
  }
  assert.equal(fn('\r=1').startsWith('"') && fn('\r=1').endsWith('"'), true, 'carriage return cell stays quoted');
  assert.equal(fn('-42'), '-42');
  assert.equal(cellValue(fn('  -42')).startsWith("'"), true);
});

test('batch6 index enforces a strict offline content security policy', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || '';
  assert.ok(csp, 'index.html carries a CSP meta policy');
  for (const directive of [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'none'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'"
  ]) {
    assert.ok(csp.includes(directive), `missing ${directive}`);
  }
  assert.ok(!csp.includes('unsafe-inline'), 'CSP must not allow inline script or style');
});

test('batch6 browser audit uses portable Playwright Chromium, not system Chrome', () => {
  const src = readFileSync(new URL('../scripts/browser-audit.mjs', import.meta.url), 'utf8');
  assert.ok(!/channel:\s*['"]chrome['"]/.test(src), 'audit must not require /opt/google/chrome');
  assert.ok(/chromium\.launch\(\{/.test(src), 'audit still launches Chromium');
});

test('batch6 documented verification counts match the declared test files', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const files = [...pkg.scripts.test.matchAll(/(?:^|\s)([\w./-]+\.test\.(?:mjs|cjs|js))(?=\s|$)/g)]
    .map((match) => match[1]);
  assert.equal(new Set(files).size, files.length, 'test command must not repeat a file');
  const counts = new Map(files.map((file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    return [file, (source.match(/^\s*test\s*\(/gm) || []).length];
  }));
  const count = (file) => counts.get(file);
  const domCount = count('ui.test.cjs') + count('ui2.test.cjs') + count('ui3.test.cjs');
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  assert.equal(total, 376);

  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const devpost = readFileSync(new URL('../DEVPOST_UPGRADE.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`**${total} tests passed, 0 failed, 0 skipped**`), 'README total matches the declared suite');
  assert.ok(devpost.includes(`**${total} passed, 0 failed, 0 skipped.**`), 'Devpost total matches the declared suite');

  const rows = [
    ['Original engine checks', count('test/dsp.test.mjs')],
    ['Deepened invariant checks', count('test/invariants.test.mjs')],
    ['Extended edge-case checks', count('test/extended.test.mjs')],
    ['Analysis, root, hash and exporter checks', count('test/analysis.test.mjs')],
    ['L510 numerical hardening checks', count('test/l510-revamp.test.mjs')],
    ['DOM and controller checks', domCount],
    ['Batch 6 hardening checks', count('test/batch6-hardening.test.mjs')],
    ['Judge demo checks', count('test/judge-demo.test.cjs')]
  ];
  for (const [label, value] of rows) {
    assert.ok(devpost.includes(`| ${label} | ${value} tests |`), `${label} row matches the declared suite`);
  }
  assert.ok(devpost.includes(`| Test files | ${files.length} |`), 'test-file count matches the declared suite');
});
