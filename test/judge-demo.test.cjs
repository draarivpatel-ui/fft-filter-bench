/* Judge demo regression tests: the real page scripts, driven by a fake clock. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('../dom-harness.cjs');

const ROOT = path.join(__dirname, '..');
const D = require('../src/dsp.cjs');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const ascii = /^[\x00-\x7f]*$/;

function bench() {
  const clock = { now: 0 };
  const h = boot(ROOT, { beforeBoot: ({ sandbox }) => { sandbox.performance = { now: () => clock.now }; } });
  assert.deepEqual(h.errors, [], 'startup console errors: ' + h.errors.join(' | '));
  h.clock = clock;
  h.advance = ms => {
    clock.now += ms;
    for (const callback of [...h.intervals.values()]) callback();
  };
  return h;
}

const tiles = h => Array.from(h.get('judgeTiles').querySelectorAll('div'),
  tile => [tile.querySelector('dt').textContent, tile.querySelector('dd').textContent]);
const status = h => h.get('judgeStatus').textContent;
const attr = (html, id) => new RegExp(`id="${id}"[^>]*value="([^"]*)"`).exec(html)?.[1];

test('judge demo script plays three ten second experiments on the voice-band stimulus', () => {
  const h = bench();
  const script = h.sandbox.__FFTB__.judge.buildScript();
  assert.equal(script.phaseMs, 10000);
  assert.equal(script.totalMs, 30000);
  assert.equal(script.phases.map(phase => phase.setup.preset).join(), 'voiceBand,voiceBand,voiceBand');
  assert.equal(script.phases.map(phase => phase.view.status).join(' | '), [
    'Experiment 1 of 3. Reject the interferer.',
    'Experiment 2 of 3. Windows trade width for depth.',
    'Experiment 3 of 3. The verifier reports a failure.'
  ].join(' | '));
  assert.equal(script.phases.map(phase => phase.view.tiles.length).join(), '5,4,5');
  assert.equal(script.summary.status, '3 experiments replayed in 30 s on the local DSP engine.');
  assert.equal(JSON.stringify(h.sandbox.__FFTB__.judge.buildScript()), JSON.stringify(script));
  h.dispose();
});

test('judge demo gains are the engine response at the two tone frequencies', () => {
  const h = bench();
  const script = h.sandbox.__FFTB__.judge.buildScript();
  const s = h.sandbox.__FFTB__.state;
  const coeffs = D.designFilter({ family: s.family, fc: s.fc, rippleDb: s.rippleDb });
  for (const [index, hz] of [[0, s.tone1Hz], [1, s.tone2Hz]]) {
    const gain = D.linearToDb(D.biquadFrequencyResponse(coeffs, D.TAU * hz / s.sampleRate).magnitude);
    assert.equal(script.tones[index].gainDb, gain);
    assert.equal(script.phases[0].view.tiles[index][0], `Gain at tone ${index === 0 ? 'A' : 'B'} (${hz} Hz)`);
    assert.equal(script.phases[0].view.tiles[index][1], gain.toFixed(2) + ' dB');
  }
  assert.equal(script.rejectionDb, script.tones[0].gainDb - script.tones[1].gainDb);
  assert.equal(script.phases[0].view.verdict, `Tone B rejected by ${script.rejectionDb.toFixed(1)} dB`);
  assert.ok(script.rejectionDb > 0, 'the lowpass must attenuate tone B more than tone A');
  const stability = D.biquadStability(coeffs);
  assert.equal(script.phases[0].view.tiles[4][1],
    `${stability.stable ? 'Stable' : 'Unstable'}, max pole radius ${stability.maxPoleRadius.toFixed(5)}`);
  assert.equal(script.phases[0].view.tiles[3][1], D.biquadFrequencyResponse(coeffs, 0).groupDelay.toFixed(2) + ' samples');
  h.dispose();
});

test('judge demo window results are the engine spec check for each window', () => {
  const h = bench();
  const script = h.sandbox.__FFTB__.judge.buildScript();
  const s = h.sandbox.__FFTB__.state;
  const nyq = s.sampleRate / 2;
  const mask = attenDb => ({
    passband: [0, 2000 / nyq], stopbands: [[9000 / nyq, 1]], rippleDb: 1.5, attenDb, transitionWidth: 7000 / nyq
  });
  const text = check => `${Number.isFinite(check.stopbandMaxDb) ? check.stopbandMaxDb.toFixed(1) + ' dB' : 'not measured'}, ` +
    `${Number.isFinite(check.transitionHz) ? Math.round(check.transitionHz) + ' Hz' : 'not measured'}, ${check.pass ? 'PASS' : 'FAIL'}`;
  for (const [attenDb, checks] of [[40, script.windows], [60, script.strictWindows]]) {
    assert.equal(checks.length, 3);
    checks.forEach((entry, index) => {
      const fir = D.designFirLowpass({ taps: s.firTaps, fc: s.fc, window: entry.window });
      const sweep = D.firBode(fir.coefficients, 512);
      const check = D.specMaskCheck({ freq: sweep.freq, mag: sweep.mag }, { ...mask(attenDb), symmetryErrorMax: 0.001 },
        { symmetryError: D.firSymmetryError(fir.coefficients),
          evaluateMagnitudeDb: f => D.linearToDb(D.firFrequencyResponse(fir.coefficients, Math.PI * f).magnitude) });
      assert.equal(entry.pass, check.pass, entry.window);
      assert.equal(entry.stopbandMaxDb, check.measured.stopbandMaxDb, entry.window);
      assert.equal(entry.transitionHz, check.measured.worstTransitionWidth * nyq, entry.window);
      const tile = script.phases[attenDb === 40 ? 1 : 2].view.tiles[index + (attenDb === 40 ? 1 : 2)];
      assert.equal(tile[1], text(entry), entry.window);
    });
  }
  const sweep = D.biquadBode(D.designFilter({ family: s.family, fc: s.fc, rippleDb: s.rippleDb }), 512);
  const iir = D.specMaskCheck({ freq: sweep.freq, mag: sweep.mag }, mask(60),
    { evaluateMagnitudeDb: f => D.linearToDb(D.biquadFrequencyResponse(D.designFilter({ family: s.family, fc: s.fc, rippleDb: s.rippleDb }), Math.PI * f).magnitude) });
  assert.equal(script.strictIir.pass, iir.pass);
  assert.equal(script.strictIir.stopbandMaxDb, iir.measured.stopbandMaxDb);
  assert.equal(script.phases[2].view.tiles[1][1], text(script.strictIir));
  h.dispose();
});

test('judge demo keeps the honest failure instead of clearing the strict mask', () => {
  const h = bench();
  const script = h.sandbox.__FFTB__.judge.buildScript();
  const shown = script.strictWindows.find(check => check.window === script.phases[2].setup.window);
  const expected = (shown.pass && script.strictIir.pass) ? 'SAMPLED SPEC PASS' : 'SAMPLED SPEC FAIL';
  assert.equal(script.phases[2].view.verdict, expected);
  assert.equal(script.phases[2].view.risk, expected.endsWith('FAIL'));
  assert.equal(script.strictIir.pass, false, 'one biquad section cannot hold a 60 dB stopband here');
  const passing = script.strictWindows.filter(check => check.pass).length + Number(script.strictIir.pass);
  assert.equal(script.summary.verdict, `${passing} of 4 designs meet the ${h.sandbox.__FFTB__.judge.mask.strictAttenDb} dB mask`);
  assert.equal(script.summary.tiles[2][1], `${passing} of 4`);
  const deepest = script.windows.reduce((best, check) => check.stopbandMaxDb < best.stopbandMaxDb ? check : best, script.windows[0]);
  assert.equal(script.summary.tiles[1][1], `${deepest.window[0].toUpperCase()}${deepest.window.slice(1)}, ${deepest.stopbandMaxDb.toFixed(1)} dB`);
  h.dispose();
});

test('judge demo playback follows the clock and ends with the summary', () => {
  const h = bench();
  const button = h.get('judgeRun');
  assert.equal(button.textContent, 'Run 30s Judge Demo');
  assert.equal(h.get('judgeBody').hidden, true);
  button.click();
  assert.equal(button.textContent, 'Stop demo');
  assert.equal(h.intervals.size, 1);
  assert.equal(status(h), 'Experiment 1 of 3. Reject the interferer.');
  assert.equal(h.get('judgeBody').hidden, false);
  assert.equal(tiles(h).length, 5);
  assert.equal(h.get('presetSelect').value, 'voiceBand');
  h.advance(9999);
  assert.equal(status(h), 'Experiment 1 of 3. Reject the interferer.');
  h.advance(1);
  assert.equal(status(h), 'Experiment 2 of 3. Windows trade width for depth.');
  assert.equal(h.get('windowSelect').value, 'blackman');
  assert.equal(h.get('specAttenDb').value, '40');
  assert.equal(h.get('presetSelect').value, 'custom');
  assert.equal(tiles(h).length, 4);
  h.advance(10000);
  assert.equal(status(h), 'Experiment 3 of 3. The verifier reports a failure.');
  assert.equal(h.get('specAttenDb').value, '60');
  assert.equal(tiles(h).length, 5);
  assert.equal(h.get('judgeVerdict').textContent, h.get('specBadge').textContent, 'the card must agree with the live spec badge');
  assert.equal(h.get('judgeVerdict').classList.contains('fail'), true);
  h.advance(9999);
  assert.match(status(h), /^Experiment 3 of 3/);
  h.advance(1);
  assert.equal(status(h), '3 experiments replayed in 30 s on the local DSP engine.');
  assert.equal(button.textContent, 'Run 30s Judge Demo');
  assert.equal(h.intervals.size, 0, 'the playback timer is cleared');
  assert.equal(tiles(h).length, 3);
  assert.deepEqual(h.errors, []);
  h.dispose();
});

test('a second press or any control input stops the demo and hands control back', () => {
  const h = bench();
  const button = h.get('judgeRun');
  button.click();
  button.click();
  assert.equal(button.textContent, 'Run 30s Judge Demo');
  assert.equal(h.intervals.size, 0);
  assert.match(status(h), /Demo stopped before the summary/);

  button.click();
  h.advance(10000);
  assert.equal(status(h), 'Experiment 2 of 3. Windows trade width for depth.');
  h.event(h.get('cutoff'), 'input');
  assert.equal(button.textContent, 'Run 30s Judge Demo');
  assert.equal(h.intervals.size, 0);
  assert.match(status(h), /Demo stopped before the summary/);
  h.advance(25000);
  assert.match(status(h), /Demo stopped before the summary/, 'no further phase appears');

  button.click();
  assert.equal(h.intervals.size, 1);
  h.get('resetBtn').click();
  assert.equal(h.intervals.size, 0);
  assert.equal(button.textContent, 'Run 30s Judge Demo');

  button.click();
  h.get('presetSelect').value = 'antiAlias';
  h.event(h.get('presetSelect'), 'change');
  assert.equal(h.intervals.size, 0);
  assert.equal(h.get('presetSelect').value, 'antiAlias');

  button.click();
  h.get('randomBtn').click();
  assert.equal(h.intervals.size, 0);
  assert.deepEqual(h.errors, []);
  h.dispose();
});

test('judge demo phase lookup follows elapsed time', () => {
  const h = bench();
  const at = h.sandbox.__FFTB__.judge.phaseIndexAt;
  assert.deepEqual([0, 9999, 10000, 19999, 20000, 29999, 30000, 1e9, -5, NaN].map(ms => at(ms, 3)),
    [0, 0, 1, 1, 2, 2, 2, 2, 0, 0]);
  assert.equal(at(25000, 4), 2);
  h.dispose();
});

test('index.html wires one typed judge demo button and a polite live proof card above the plots', () => {
  const html = read('index.html');
  assert.equal(html.split('Run 30s Judge Demo').length - 1, 1, 'one button label');
  assert.match(html, /<button id="judgeRun" class="btn btn-primary" type="button" aria-controls="judgeProof">Run 30s Judge Demo<\/button>/);
  assert.equal(html.split('id="judgeProof"').length - 1, 1);
  assert.match(html, /<div id="judgeProof" class="proof-card" aria-live="polite">/);
  assert.match(html, /<p id="judgeStatus" class="proof-status">[^<]+<\/p>/);
  assert.match(html, /<dl id="judgeTiles" class="proof-tiles"><\/dl>/);
  assert.match(html, /<section class="stage"[^>]*>\s*<section class="panel judge-panel"/, 'the judge panel opens the stage');
  assert.ok(html.indexOf('class="problem"') < html.indexOf('id="judgeRun"'), 'the problem is stated first');
  assert.ok(html.indexOf('id="judgeProof"') < html.indexOf('class="plot-grid"'), 'the proof card precedes the plots');
  assert.ok(html.indexOf('id="judgeProof"') < html.indexOf('id="signalCanvas"'), 'the proof card precedes the first plot');
  assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="https?:/);
});

test('the demo mask starts from the spec defaults printed on the page', () => {
  const html = read('index.html');
  const mask = bench().sandbox.__FFTB__.judge.mask;
  assert.equal(mask.edge1Hz, Number(attr(html, 'specEdge1Hz')));
  assert.equal(mask.edge2Hz, Number(attr(html, 'specEdge2Hz')));
  assert.equal(mask.rippleDb, Number(attr(html, 'specRippleDb')));
  assert.equal(mask.attenDb, Number(attr(html, 'specAttenDb')));
  assert.equal(mask.symmetryErr, Number(attr(html, 'specSymmetryErr')));
  assert.ok(mask.strictAttenDb > mask.attenDb, 'the third experiment tightens the mask');
  assert.ok(Object.isFrozen(mask));
});

test('judge demo markup, styles and strings are ASCII and never use a dash', () => {
  const html = read('index.html');
  const panel = /<section class="panel judge-panel"[\s\S]*?<\/section>/.exec(html)?.[0];
  assert.ok(panel, 'the judge panel exists');
  assert.match(panel, ascii);
  assert.doesNotMatch(panel, /class="eyebrow"|class="tagline"|<img|<script|<link/);
  const css = read('style.css');
  for (const rule of ['.judge-panel', '.judge-lead', '.proof-card', '.proof-status', '.proof-verdict', '.proof-tiles']) {
    assert.ok(css.includes(rule + ' {') || css.includes(rule + '.'), rule);
  }
  const block = css.slice(css.indexOf('/* Judge demo'), css.indexOf('.badge-ok'));
  assert.match(block, ascii);
  const script = bench().sandbox.__FFTB__.judge.buildScript();
  const strings = [script.summary.status, script.summary.verdict, ...script.summary.tiles.flat(),
    ...script.phases.flatMap(phase => [phase.view.status, phase.view.verdict, ...phase.view.tiles.flat()])];
  for (const text of strings) {
    assert.match(text, ascii, text);
    assert.doesNotMatch(text, /[\u2013\u2014]/, text);
  }
});

test('the proof card is written with textContent only and keeps AA contrast in both themes', () => {
  const app = read('app.js');
  const block = app.slice(app.indexOf('/* ------------------------------ Judge demo'), app.indexOf('/* ------------------------------ Self-tests'));
  assert.ok(block.length > 1000);
  assert.doesNotMatch(block, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.match(block, /dt\.textContent = term;/);
  assert.match(block, /dd\.textContent = value;/);
  assert.match(app, /\$\('judgeRun'\)\.addEventListener\('click', runJudge\)/);
  const css = read('style.css');
  const tokens = theme => Object.fromEntries([...theme.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-f]{6})/g)].map(m => [m[1], m[2]]));
  const light = tokens(/:root\s*\{([^}]*)\}/.exec(css)[1]);
  const dark = tokens(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css)[1]);
  const channel = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = hex => { const n = parseInt(hex.slice(1), 16); return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255); };
  const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const [name, theme] of [['light', light], ['dark', dark]]) {
    assert.ok(ratio(theme['--fir'], theme['--surface-2']) >= 4.5, `${name} pass verdict`);
    assert.ok(ratio(theme['--warn'], theme['--surface-2']) >= 4.5, `${name} fail verdict`);
    assert.ok(ratio(theme['--muted'], theme['--surface-2']) >= 4.5, `${name} tile labels`);
    assert.ok(ratio(theme['--text'], theme['--surface-2']) >= 4.5, `${name} tile values`);
  }
  assert.match(css, /\.proof-verdict\.fail\s*\{\s*color:\s*var\(--warn\)/);
  assert.match(css, /\.proof-tiles dt\s*\{[^}]*color:\s*var\(--muted\)/);
});

test('phone layout shows the judge panel first and print leaves it out', () => {
  const css = read('style.css');
  const narrow = (css.match(/@media \(max-width: 980px\) \{[^@]*\n\}/g) ?? [])
    .find(block => block.includes('.stage > .judge-panel') && block.includes('.stage > .audition-panel'));
  assert.ok(narrow, 'the one-column layout puts the judge panel before the listen bar');
  assert.match(narrow, /\.stage > \.judge-panel \{ order: -2; \}/);
  assert.match(narrow, /\.stage > \.audition-panel \{ order: -1; \}/);
  const print = /@media print\s*\{([\s\S]*)/.exec(css)?.[1] ?? '';
  assert.match(print, /\.judge-panel[^{]*\{\s*display:\s*none !important;/);
});
