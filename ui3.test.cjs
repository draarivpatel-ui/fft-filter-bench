/* L510 keyboard, chart-endpoint and accessible-name regression tests. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./dom-harness.cjs');

function bench(options) {
  const h = boot(__dirname, options);
  assert.deepEqual(h.errors, [], 'startup console errors: ' + h.errors.join(' | '));
  return h;
}

function strokePaths(ctx) {
  const paths = [];
  let current = null;
  for (const call of ctx.calls) {
    if (call.name === 'beginPath') current = { points: [] };
    else if ((call.name === 'moveTo' || call.name === 'lineTo') && current) current.points.push(call.args);
    else if (call.name === 'stroke' && current) { paths.push(current); current = null; }
  }
  return paths;
}

test('waveform polylines reach the final sample at the right plot edge', () => {
  const fs = require('node:fs');
  const css = fs.readFileSync(require('node:path').join(__dirname, 'style.css'), 'utf8');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*transition-property/, 'reduced-motion rule must remove transform motion');
  assert.match(css, /@media\s+print\b[\s\S]*\.controls-panel[\s\S]*display:\s*none/, 'print CSS must hide interactive controls');
  assert.match(css, /input\[type="range"\]\s*\{[^}]*min-height:\s*32px/, 'range inputs must be WCAG-sized targets');
  assert.match(css, /@media\s+print\b[\s\S]*:root\[data-theme="dark"\]/, 'print tokens must override the dark theme');
  assert.match(css, /:root\.print-mode\s*\{[^}]*--surface-2:\s*#f2f5f9/, 'beforeprint needs a screen-visible print palette');
  const appJs = fs.readFileSync(require('node:path').join(__dirname, 'app.js'), 'utf8');
  assert.match(appJs, /beforeprint[\s\S]*setPrintMode\(true\)/, 'plots must redraw in the print palette');
  assert.match(appJs, /afterprint[\s\S]*setPrintMode\(false\)/, 'plots must redraw back after printing');
  const h = bench();
  const paths = strokePaths(h.get('signalCanvas').getContext('2d')).filter(p => p.points.length > 100);
  assert.ok(paths.length >= 3, `expected input, IIR and FIR traces, got ${paths.length}`);
  const rightEdge = 880 - 12;
  for (const [index, path] of paths.entries()) {
    const maxX = Math.max(...path.points.map(p => p[0]));
    assert.ok(Math.abs(maxX - rightEdge) < 0.01, `trace ${index} ends at x ${maxX}, not ${rightEdge}`);
  }
  h.dispose();
});

test('signal arrow keys move exactly one sample and Shift moves ten', () => {
  const h = bench();
  const canvas = h.get('signalCanvas');
  h.key(canvas, 'End');
  assert.match(h.get('signalReadout').textContent, /sample 2047/);
  h.key(canvas, 'ArrowLeft');
  assert.match(h.get('signalReadout').textContent, /sample 2046/);
  h.key(canvas, 'ArrowLeft', { shiftKey: true });
  assert.match(h.get('signalReadout').textContent, /sample 2036/);
  h.key(canvas, 'ArrowRight');
  assert.match(h.get('signalReadout').textContent, /sample 2037/);
  h.dispose();
});

test('spec mask canvas is a static labelled image rather than a fake application', () => {
  const h = bench();
  const canvas = h.get('specCanvas');
  assert.equal(canvas.getAttribute('role'), 'img');
  assert.equal(canvas.getAttribute('tabindex'), null);
  h.dispose();
});

test('z-plane marker accessible names carry coordinates and multiplicity', () => {
  const h = bench();
  const marker = h.get('poleZeroSvg').querySelector('.pz-mark');
  assert.ok(marker, 'expected an interactive pole or zero marker');
  const label = marker.getAttribute('aria-label');
  assert.match(label, /zero|pole/);
  assert.match(label, /[-+]\d+\.\d+[-+]\d+\.\d+i/);
  assert.match(label, /multiplicity \d+/);
  h.dispose();
});
