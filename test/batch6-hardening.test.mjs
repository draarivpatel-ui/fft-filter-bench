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
