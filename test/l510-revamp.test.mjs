import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../src/dsp.mjs';

test('parsevalEnergy rejects a mismatched time-domain imaginary part', () => {
  assert.throws(
    () => D.parsevalEnergy([1, 0], [0], [1, 0], [0, 0]),
    /timeImag.*length|time-domain imaginary/i
  );
});

test('synthesizeSignal rejects nonfinite and nonphysical generation parameters', () => {
  assert.throws(() => D.synthesizeSignal({ fs: 0 }), /sample rate/i);
  assert.throws(() => D.synthesizeSignal({ fs: NaN }), /sample rate/i);
  assert.throws(() => D.synthesizeSignal({ noise: NaN }), /noise/i);
  assert.throws(() => D.synthesizeSignal({ tones: [{ freqHz: NaN, amp: 1 }] }), /tone frequency/i);
  assert.throws(() => D.synthesizeSignal({ tones: [{ freqHz: 1000, amp: Infinity }] }), /tone amplitude/i);
});

test('biquadFrequencyResponse terminates finitely for an all-zero numerator', () => {
  const coeffs = { b0: 0, b1: 0, b2: 0, a1: -0.4, a2: 0.2 };
  for (const w of [0, 0.37, Math.PI]) {
    const r = D.biquadFrequencyResponse(coeffs, w);
    assert.equal(r.magnitude, 0);
    assert.ok(Number.isFinite(r.phase), `phase at ${w}`);
    assert.ok(Number.isFinite(r.groupDelay), `group delay at ${w}`);
  }
});

test('firFrequencyResponseEx terminates finitely for all-zero coefficients', () => {
  for (const w of [0, 0.37, Math.PI]) {
    const r = D.firFrequencyResponseEx([0, 0, 0, 0], w);
    assert.equal(r.magnitude, 0);
    assert.ok(Number.isFinite(r.phase), `phase at ${w}`);
    assert.ok(Number.isFinite(r.groupDelay), `group delay at ${w}`);
  }
});

test('polyRoots avoids quadratic cancellation on widely separated real roots', () => {
  const r = D.polyRoots([1, -1e8, 1]);
  assert.equal(r.roots.length, 2);
  const sorted = r.roots.map(z => z.real).sort((a, b) => a - b);
  assert.ok(Math.abs(sorted[0] - 1e-8) < 1e-12, `small root ${sorted[0]}`);
  assert.ok(Math.abs(sorted[1] - 1e8) / 1e8 < 1e-12, `large root ${sorted[1]}`);
  assert.ok(Math.abs(sorted[0] * sorted[1] - 1) < 1e-8, `product ${sorted[0] * sorted[1]}`);
});

test('biquadPoleZero reports only finite zeros for a degenerate linear numerator', () => {
  const pz = D.biquadPoleZero({ b0: 0, b1: 2, b2: 1, a1: -0.2, a2: 0.1 });
  assert.equal(pz.zeros.length, 1);
  assert.ok(Math.abs(pz.zeros[0].real + 0.5) < 1e-12, `zero ${pz.zeros[0].real}`);
  assert.equal(pz.zeros[0].imag, 0);
});

test('specMaskCheck rejects a nonfinite or non-monotonic frequency axis', () => {
  const spec = { passband: [0, 0.2], stopbands: [[0.4, 1]], rippleDb: 1, attenDb: 40, transitionWidth: 0.25 };
  assert.throws(() => D.specMaskCheck({ freq: [0, NaN, 1], mag: [0, 0, 0] }, spec), /freq/i);
  assert.throws(() => D.specMaskCheck({ freq: [0, 0.7, 0.4, 1], mag: [0, 0, 0, 0] }, spec), /increasing|monotonic/i);
});
