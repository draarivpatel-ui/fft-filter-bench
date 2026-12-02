/**
 * FFT Filter Bench DSP engine.
 *
 * Zero dependencies. Radix-2 Cooley-Tukey FFT, IFFT, window functions,
 * windowed-sinc FIR design, direct-form convolution, direct-form II
 * transposed biquad filtering, RBJ-style biquad design (Butterworth lowpass
 * and highpass, Chebyshev Type I lowpass, bandpass), pole-zero analysis,
 * analytic frequency response with group delay, stability diagnostics,
 * test-signal synthesis, and CSV / WAV / JSON / C-header exporters.
 *
 * Frequency convention throughout this file: `fc` is normalized in
 * cycles per sample, 0 < fc < 0.5. The corresponding digital radian
 * frequency is w = 2 * PI * fc. Bode arrays use `freq = w / PI`, that is
 * 0 at DC and 1 at Nyquist.
 */
'use strict';

export const PI = Math.PI;
export const TAU = 2 * PI;
export const SCHEMA_VERSION = 2;

/* -------------------------------------------------------------------------- */
/* Numeric helpers                                                            */
/* -------------------------------------------------------------------------- */

const EPS = 1e-12;

export function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Validate a normalized cutoff. Throws on nonfinite or out-of-range input. */
export function validateCutoff(fc) {
  if (!isFiniteNumber(fc) || fc < 1e-6 || fc >= 0.5) {
    throw new RangeError(`cutoff must satisfy 1e-6 <= fc < 0.5, got ${fc}`);
  }
  return fc;
}

function validateQ(Q) {
  if (!isFiniteNumber(Q) || Q < 1e-6) throw new RangeError(`Q must be >= 1e-6, got ${Q}`);
  return Q;
}

export function dbToLinear(db) { return Math.pow(10, db / 20); }
export function linearToDb(mag) { return 20 * Math.log10(Math.max(Math.abs(mag), EPS)); }

/* -------------------------------------------------------------------------- */
/* FFT primitives                                                             */
/* -------------------------------------------------------------------------- */

export function isPowerOfTwo(n) {
  // Use exact integer division so values above 2^31 are not truncated by
  // JavaScript's 32-bit bitwise operators and neighbors of large powers do
  // not false-positive through log2 rounding.
  if (!Number.isSafeInteger(n) || n <= 0) return false;
  let v = n;
  while (v % 2 === 0) v /= 2;
  return v === 1;
}

export function nextPowerOfTwo(n) {
  if (!isFiniteNumber(n) || n <= 0) return 1;
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

export function bitReverseIndex(i, bits) {
  let rev = 0;
  for (let b = 0; b < bits; b++) {
    rev = (rev << 1) | (i & 1);
    i >>= 1;
  }
  return rev;
}

/**
 * In-place radix-2 decimation-in-time Cooley-Tukey FFT.
 * Forward transform uses e^(-jw); inverse uses e^(+jw) and divides by N.
 */
export function fft(real, imag, inverse = false) {
  const n = real.length;
  if (n !== imag.length) throw new RangeError('real and imag lengths must match');
  if (!isPowerOfTwo(n)) throw new RangeError(`FFT length must be power of 2, got ${n}`);
  const bits = Math.round(Math.log2(n));

  for (let i = 0; i < n; i++) {
    const j = bitReverseIndex(i, bits);
    if (j > i) {
      const tr = real[i]; real[i] = real[j]; real[j] = tr;
      const ti = imag[i]; imag[i] = imag[j]; imag[j] = ti;
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const half = len / 2;
    const angle = (inverse ? TAU : -TAU) / len;
    const wr = Math.cos(angle), wi = Math.sin(angle);
    for (let base = 0; base < n; base += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < half; j++) {
        const u = base + j, v = u + half;
        const tr = cr * real[v] - ci * imag[v];
        const ti = cr * imag[v] + ci * real[v];
        real[v] = real[u] - tr; imag[v] = imag[u] - ti;
        real[u] += tr; imag[u] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) { real[i] *= invN; imag[i] *= invN; }
  }
}

export function fftReal(input) {
  const real = new Float64Array(input);
  const imag = new Float64Array(real.length);
  fft(real, imag, false);
  return { real, imag };
}

export function ifftReal(real, imag) {
  const r = new Float64Array(real), i = new Float64Array(imag);
  fft(r, i, true);
  return r;
}

export function magnitude(real, imag) {
  const n = Math.min(real.length, imag.length);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.hypot(real[i], imag[i]);
  return out;
}

export function phase(real, imag) {
  const n = Math.min(real.length, imag.length);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.atan2(imag[i], real[i]);
  return out;
}

/** Parseval: sum|x[n]|^2 = (1/N) * sum|X[k]|^2. */
export function parsevalEnergy(timeReal, timeImag, freqReal, freqImag) {
  const n = timeReal.length;
  if ((timeImag && timeImag.length !== n) || freqReal.length !== n || freqImag.length !== n) {
    throw new RangeError('timeReal, timeImag and frequency arrays must share one length');
  }
  let timeEnergy = 0, freqEnergy = 0;
  for (let i = 0; i < n; i++) {
    timeEnergy += timeReal[i] * timeReal[i] + (timeImag?.[i] || 0) * (timeImag?.[i] || 0);
    freqEnergy += freqReal[i] * freqReal[i] + freqImag[i] * freqImag[i];
  }
  return { timeEnergy, freqEnergy: freqEnergy / n };
}

/** Convert an FFT bin index to cycles per sample. */
export function binFrequency(index, n) { return index / n; }

/** Hann, Hamming, Blackman, and rectangular analysis windows. */
export function windowFunction(name, length) {
  if (!Number.isInteger(length) || length < 1) throw new RangeError('window length must be a positive integer');
  const out = new Float64Array(length);
  const m = length > 1 ? length - 1 : 1;
  for (let n = 0; n < length; n++) {
    const c = TAU * n / m;
    if (name === 'hann') out[n] = 0.5 - 0.5 * Math.cos(c);
    else if (name === 'hamming') out[n] = 0.54 - 0.46 * Math.cos(c);
    else if (name === 'blackman') out[n] = 0.42 - 0.5 * Math.cos(c) + 0.08 * Math.cos(2 * c);
    else if (name === 'rectangular') out[n] = 1;
    else throw new RangeError(`unknown window: ${name}`);
  }
  return out;
}

export const WINDOW_NAMES = ['rectangular', 'hann', 'hamming', 'blackman'];
export const FILTER_FAMILIES = ['butterworth', 'chebyshev', 'highpass', 'bandpass'];

/* -------------------------------------------------------------------------- */
/* Signal synthesis                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Deterministic synthetic benchmark signal. A sum of sinusoids plus optional
 * white noise from a seeded Mulberry32 generator. This is a benchmark
 * stimulus, not a measurement of any physical system.
 */
export function synthesizeSignal(options = {}) {
  const requestedN = options.n ?? 1024;
  if (!isFiniteNumber(requestedN) || requestedN <= 0) throw new RangeError(`n must be positive and finite, got ${requestedN}`);
  const n = nextPowerOfTwo(requestedN);
  const fs = options.fs ?? 48000;
  if (!isFiniteNumber(fs) || fs <= 0) throw new RangeError(`sample rate must be positive and finite, got ${fs}`);
  const tones = options.tones ?? [
    { freqHz: 1000, amp: 0.8 }, { freqHz: 7000, amp: 0.5 }, { freqHz: 17000, amp: 0.3 }
  ];
  if (!Array.isArray(tones)) throw new RangeError('tones must be an array');
  for (const tone of tones) {
    if (!isFiniteNumber(tone.freqHz) || tone.freqHz < 0) throw new RangeError(`tone frequency must be nonnegative and finite, got ${tone.freqHz}`);
    if (!isFiniteNumber(tone.amp)) throw new RangeError(`tone amplitude must be finite, got ${tone.amp}`);
  }
  const rawNoise = options.noise ?? 0.1;
  if (!isFiniteNumber(rawNoise)) throw new RangeError(`noise must be finite, got ${rawNoise}`);
  const noise = clamp(rawNoise, 0, 2);
  const seed = options.seed ?? 12345;
  if (!isFiniteNumber(seed)) throw new RangeError(`seed must be finite, got ${seed}`);
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    let v = 0;
    for (const tone of tones) v += tone.amp * Math.sin(TAU * tone.freqHz * t);
    v += noise * (2 * rand() - 1);
    out[i] = v;
  }
  return { samples: out, sampleRate: fs, tones, noise, seed };
}

/* -------------------------------------------------------------------------- */
/* FIR design and filtering                                                   */
/* -------------------------------------------------------------------------- */

/** Direct-form FIR convolution with zero initial state. */
export function firFilter(input, coefficients) {
  const n = input.length, m = coefficients.length;
  const output = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = 0; j < m && j <= i; j++) acc += coefficients[j] * input[i - j];
    output[i] = acc;
  }
  return output;
}

/**
 * Windowed-sinc lowpass FIR. Odd tap count keeps the response linear phase,
 * and normalization gives unity DC gain.
 */
export function designFirLowpass(options = {}) {
  const taps = options.taps ?? 33;
  if (!Number.isInteger(taps) || taps < 3 || taps > 1025) throw new RangeError('taps must be an integer in [3, 1025]');
  const fc = validateCutoff(options.fc ?? 0.2);
  const windowName = options.window ?? 'hamming';
  const w = windowFunction(windowName, taps);
  const h = new Float64Array(taps);
  const mid = (taps - 1) / 2;
  let sum = 0;
  for (let n = 0; n < taps; n++) {
    const k = n - mid;
    const ideal = Math.abs(k) < EPS ? 2 * fc : Math.sin(TAU * fc * k) / (PI * k);
    h[n] = ideal * w[n];
    sum += h[n];
  }
  for (let n = 0; n < taps; n++) h[n] /= sum;
  return { coefficients: h, taps, fc, window: windowName };
}

/** |H(e^jw)| of a real FIR coefficient vector. */
export function firFrequencyResponse(coefficients, w) {
  let r = 0, i = 0;
  for (let n = 0; n < coefficients.length; n++) {
    r += coefficients[n] * Math.cos(n * w);
    i -= coefficients[n] * Math.sin(n * w);
  }
  return { magnitude: Math.hypot(r, i), phase: Math.atan2(i, r) };
}

/* -------------------------------------------------------------------------- */
/* Biquad filtering                                                           */
/* -------------------------------------------------------------------------- */

/** Direct form II transposed biquad. a0 is normalized to 1. */
export function biquadFilter(input, coeffs) {
  const n = input.length;
  const output = new Float64Array(n);
  let w1 = 0, w2 = 0;
  const { b0, b1, b2, a1, a2 } = coeffs;
  for (let i = 0; i < n; i++) {
    const x = input[i];
    const y = b0 * x + w1;
    w1 = b1 * x - a1 * y + w2;
    w2 = b2 * x - a2 * y;
    output[i] = y;
  }
  return output;
}

/**
 * RBJ-style lowpass section. `Q` controls the pole radius; Butterworth uses
 * Q = 1/sqrt(2), which places the -3.0103 dB point exactly at fc.
 */
export function designLowpass(fc, Q = Math.SQRT1_2) {
  validateCutoff(fc);
  validateQ(Q);
  const w0 = TAU * fc, cw = Math.cos(w0), alpha = Math.sin(w0) / (2 * Q);
  const s = Math.sin(w0 / 2);
  const b0 = s * s, b1 = 2 * s * s, b2 = s * s;
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** RBJ-style highpass section. Unity gain at Nyquist, zero at DC. */
export function designHighpass(fc, Q = Math.SQRT1_2) {
  validateCutoff(fc);
  validateQ(Q);
  const w0 = TAU * fc, cw = Math.cos(w0), alpha = Math.sin(w0) / (2 * Q);
  const c = Math.cos(w0 / 2);
  const b0 = c * c, b1 = -2 * c * c, b2 = c * c;
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Constant-0-dB-peak bandpass section, centered on fc. */
export function designBandpass(fc, Q = 2) {
  validateCutoff(fc);
  validateQ(Q);
  const w0 = TAU * fc, cw = Math.cos(w0), alpha = Math.sin(w0) / (2 * Q);
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  return { b0: alpha / a0, b1: 0, b2: -alpha / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** Second-order Butterworth lowpass. alias for designLowpass with Q=1/sqrt(2). */
export function butterworthLowpass(fc, fs = 1) {
  void fs;
  return designLowpass(fc, Math.SQRT1_2);
}

/**
 * Second-order Chebyshev Type I lowpass via analog prototype poles and a
 * prewarped bilinear transform.
 *
 * Analog prototype: s^2 + a1*s + a0 with poles
 *   s = -sinh(v)*sin(pi/4) +/- j*cosh(v)*cos(pi/4),
 * where v = asinh(1/eps)/2 and eps = sqrt(10^(rippleDb/10) - 1).
 * Scaling the prototype to wc = 2*tan(w0/2) with w0 = 2*PI*fc and
 * substituting s = 2*(z-1)/(z+1) keeps the ripple band ending at fc.
 * Because order 2 is even, the unscaled passband maximum is +rippleDb at
 * DC. The numerator is scaled by 10^(rippleDb/20) so the passband maximum
 * is 0 dB, matching the Butterworth reference; DC then sits at -rippleDb.
 */
export function chebyshevLowpass(fc, rippleDb = 1, fs = 1) {
  void fs;
  validateCutoff(fc);
  if (!isFiniteNumber(rippleDb) || rippleDb < 1e-6 || rippleDb > 20) {
    throw new RangeError('rippleDb must be in [1e-6, 20]');
  }
  const eps = Math.sqrt(Math.pow(10, rippleDb / 10) - 1);
  const v = Math.asinh(1 / eps) / 2;
  const sh = Math.sinh(v), ch = Math.cosh(v);
  const sr = -sh * Math.SQRT1_2, si = ch * Math.SQRT1_2;
  const a1Analog = -2 * sr;
  const a0Analog = sr * sr + si * si;
  // Prewarp at the digital cutoff w0 = 2*PI*fc so the ripple band ends at fc.
  const w0 = TAU * fc, wc = 2 * Math.tan(w0 / 2), k = 2;
  const A1 = a1Analog * wc, A0 = a0Analog * wc * wc, K = a0Analog * wc * wc;
  const d0 = k * k + A1 * k + A0;
  const d1 = -2 * k * k + 2 * A0;
  const d2 = k * k - A1 * k + A0;
  let b0 = K / d0, b1 = 2 * K / d0, b2 = K / d0;
  const a1 = d1 / d0, a2 = d2 / d0;
  // With unity DC gain this even-order prototype peaks at +rippleDb inside
  // the passband. Scale the numerator down so that interior peak is 0 dB,
  // matching the Butterworth reference. The passband then spans
  // -rippleDb .. 0 dB and DC sits at -rippleDb.
  const normalize = Math.pow(10, rippleDb / 20);
  b0 /= normalize; b1 /= normalize; b2 /= normalize;
  return { b0, b1, b2, a1, a2 };
}

/** Select a design family by name. */
export function designFilter(options = {}) {
  const family = options.family ?? 'butterworth';
  const fc = options.fc ?? 0.2;
  if (family === 'butterworth') return butterworthLowpass(fc);
  if (family === 'chebyshev') return chebyshevLowpass(fc, options.rippleDb ?? 1);
  if (family === 'highpass') return designHighpass(fc, options.Q ?? Math.SQRT1_2);
  if (family === 'bandpass') return designBandpass(fc, options.Q ?? 2);
  throw new RangeError(`unknown filter family: ${family}`);
}

/* -------------------------------------------------------------------------- */
/* Pole-zero, response and stability                                          */
/* -------------------------------------------------------------------------- */

function quadraticRoots(a, b, c) {
  // Roots of a*z^2 + b*z + c = 0. Exact degeneracies report only finite
  // roots: in the z-plane the missing companion roots sit at infinity.
  if (a === 0) {
    if (b === 0) return [];
    return [{ real: -c / b, imag: 0 }];
  }
  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const s = Math.sqrt(disc);
    if (s === 0) {
      const r = -b / (2 * a);
      return [{ real: r, imag: 0 }, { real: r, imag: 0 }];
    }
    // Numerically stable form: never subtract two nearly equal quantities
    // when resolving the small root of a widely separated pair.
    const q = -0.5 * (b + (b < 0 ? -s : s));
    const r1 = q / a;
    const r2 = q === 0 ? 0 : c / q;
    return [{ real: r1, imag: 0 }, { real: r2, imag: 0 }];
  }
  const re = -b / (2 * a), im = Math.sqrt(-disc) / (2 * Math.abs(a));
  return [{ real: re, imag: im }, { real: re, imag: -im }];
}

export function biquadPoleZero(coeffs) {
  const { b0, b1, b2, a1, a2 } = coeffs;
  return {
    zeros: quadraticRoots(b0, b1, b2),
    poles: quadraticRoots(1, a1, a2)
  };
}

/** Jury stability criterion for a real second-order denominator. */
export function biquadStability(coeffs) {
  const { a1, a2 } = coeffs;
  const jury = 1 + a1 + a2 > -EPS && 1 - a1 + a2 > -EPS && 1 - a2 > -EPS;
  const { poles, zeros } = biquadPoleZero(coeffs);
  const maxPoleRadius = Math.max(...poles.map(p => Math.hypot(p.real, p.imag)));
  const radii = zeros.map(z => Math.hypot(z.real, z.imag));
  const zerosOnUnitCircle = radii.filter(r => Math.abs(r - 1) <= 1e-9).length;
  const zerosOutsideUnitCircle = radii.filter(r => r > 1 + 1e-9).length;
  const minPhase = zeros.length === 2 && radii.every(r => r < 1 - 1e-9);
  return { stable: jury && maxPoleRadius < 1, jury, maxPoleRadius, minPhase,
    zerosOnUnitCircle, zerosOutsideUnitCircle, poles, zeros };
}

/**
 * Exact complex frequency response of a biquad, plus analytic group delay.
 *
 * B(z) = sum b_k z^-k, A(z) = sum a_k z^-k with a0 = 1.
 * Let D = d/dw and z = e^(jw). Then
 *   D arg B = -Re( sum k b_k z^-k / B ),
 * and group delay = -D(arg B - arg A) = -D arg B + D arg A.
 */
export function biquadFrequencyResponse(coeffs, w) {
  const B = [coeffs.b0, coeffs.b1, coeffs.b2];
  const A = [1, coeffs.a1, coeffs.a2];
  const parts = ww => {
    let br = 0, bi = 0, ar = 0, ai = 0;
    let dbr = 0, dbi = 0, dar = 0, dai = 0;
    for (let k = 0; k < 3; k++) {
      const c = Math.cos(k * ww), s = -Math.sin(k * ww);
      br += B[k] * c; bi += B[k] * s;
      ar += A[k] * c; ai += A[k] * s;
      dbr += -k * B[k] * c; dbi += -k * B[k] * s;
      dar += -k * A[k] * c; dai += -k * A[k] * s;
    }
    return { br, bi, ar, ai, dbr, dbi, dar, dai, b2: br * br + bi * bi, a2: ar * ar + ai * ai };
  };
  const delayFrom = p => -(p.dbr * p.br + p.dbi * p.bi) / p.b2 + (p.dar * p.ar + p.dai * p.ai) / p.a2;
  const p = parts(w);
  const magnitude = Math.sqrt(p.b2 / p.a2);
  const phase = Math.atan2(p.bi, p.br) - Math.atan2(p.ai, p.ar);
  // -D arg B + D arg A. At an exact transmission zero B = 0, the analytic
  // expression is 0/0. Evaluate one nearby point directly. Do not recurse:
  // an identically zero numerator or a unit-circle pole is singular at every
  // nearby frequency too, and recursion never reaches a base case.
  let groupDelay;
  if (p.b2 < 1e-24 || p.a2 < 1e-24) {
    const h = 1e-5;
    const nearW = clamp(w + (w < PI * 0.5 ? h : -h), 0, PI);
    const near = parts(nearW);
    groupDelay = near.b2 >= 1e-24 && near.a2 >= 1e-24 && Number.isFinite(delayFrom(near)) ? delayFrom(near) : 0;
  } else {
    groupDelay = delayFrom(p);
  }
  return { magnitude, phase, groupDelay };
}

export function biquadBode(coeffs, nPoints = 512) {
  if (!Number.isInteger(nPoints) || nPoints < 2) throw new RangeError('nPoints must be >= 2');
  const freq = new Float64Array(nPoints), mag = new Float64Array(nPoints);
  const phase = new Float64Array(nPoints), grpDelay = new Float64Array(nPoints);
  for (let i = 0; i < nPoints; i++) {
    const w = PI * i / (nPoints - 1);
    freq[i] = w / PI;
    const r = biquadFrequencyResponse(coeffs, w);
    mag[i] = linearToDb(r.magnitude);
    phase[i] = r.phase;
    grpDelay[i] = r.groupDelay;
  }
  return { freq, mag, phase, phaseUnwrapped: unwrapPhase(phase), grpDelay };
}

export function poleZeroPlotData(coeffs) {
  const { zeros, poles } = biquadPoleZero(coeffs);
  return {
    zeros: zeros.map(z => ({ x: z.real, y: z.imag })),
    poles: poles.map(p => ({ x: p.real, y: p.imag })),
    unitCircle: Array.from({ length: 128 }, (_, i) => ({ x: Math.cos(TAU * i / 128), y: Math.sin(TAU * i / 128) }))
  };
}

/** Measured attenuation of a tone after filtering, plus input/output RMS. */
export function filterDiagnostics(input, output, coeffs, toneHz, sampleRate) {
  const rms = arr => {
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / Math.max(1, arr.length));
  };
  const w = TAU * clamp(toneHz / sampleRate, 0, 0.5);
  const predicted = biquadFrequencyResponse(coeffs, w);
  return {
    inputRms: rms(input), outputRms: rms(output),
    rmsRatio: rms(output) / (rms(input) || 1),
    predictedGainDb: linearToDb(predicted.magnitude),
    peakOutput: output.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
    finite: output.every(Number.isFinite)
  };
}

/* -------------------------------------------------------------------------- */
/* Exporters                                                                  */
/* -------------------------------------------------------------------------- */

/** Escape one CSV field, quoting when needed. */
export function csvField(value) {
  let s = String(value);
  const lead = (/^[\s\p{Cf}\p{Cc}]*/u.exec(s) || [''])[0];
  const first = s.charAt(lead.length);
  const plainNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.slice(lead.length));
  if (lead.length > 0 || (first !== '' && '=+-@'.indexOf(first) !== -1 && !(first === '-' && plainNumber))) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function exportCHeader(coeffs, name = 'biquad') {
  for (const k of ['b0', 'b1', 'b2', 'a1', 'a2']) {
    if (!isFiniteNumber(coeffs[k])) throw new RangeError(`coefficient ${k} is not finite`);
  }
  let safe = String(name).replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(safe)) safe = '_' + safe;
  const upper = safe.toUpperCase();
  const guard = upper + '_H';
  const lines = [
    '/* Auto-generated biquad coefficients. a0 is normalized to 1. */',
    `#ifndef ${guard}`, `#define ${guard}`, '',
    `#define ${upper}_B0 ${coeffs.b0.toPrecision(12)}`,
    `#define ${upper}_B1 ${coeffs.b1.toPrecision(12)}`,
    `#define ${upper}_B2 ${coeffs.b2.toPrecision(12)}`,
    `#define ${upper}_A1 ${coeffs.a1.toPrecision(12)}`,
    `#define ${upper}_A2 ${coeffs.a2.toPrecision(12)}`, '',
    '/* Direct Form II Transposed */',
    `static inline float ${safe}_process(float x, float *w1, float *w2) {`,
    `    float y = ${upper}_B0 * x + *w1;`,
    `    *w1 = ${upper}_B1 * x - ${upper}_A1 * y + *w2;`,
    `    *w2 = ${upper}_B2 * x - ${upper}_A2 * y;`,
    '    return y;', '}', '', `#endif /* ${guard} */`, ''
  ];
  return lines.join('\n');
}

export function exportCSV(coeffs, name = 'biquad') {
  const rows = [['coefficient', 'value']];
  for (const key of ['b0', 'b1', 'b2', 'a1', 'a2']) rows.push([`${name}_${key}`, String(coeffs[key])]);
  return rows.map(r => r.map(csvField).join(',')).join('\n') + '\n';
}

/** Bode table CSV: normalized frequency, magnitude dB, phase rad, group delay. */
export function exportBodeCSV(bode) {
  const rows = [['freq_normalized', 'magnitude_db', 'phase_rad', 'group_delay_samples']];
  for (let i = 0; i < bode.freq.length; i++) {
    for (const key of ['freq', 'mag', 'phase', 'grpDelay']) {
      if (!Number.isFinite(bode[key][i])) throw new RangeError(`bode.${key}[${i}] is not finite`);
    }
    rows.push([bode.freq[i].toFixed(8), bode.mag[i].toFixed(8), bode.phase[i].toFixed(8), bode.grpDelay[i].toFixed(8)]);
  }
  return rows.map(r => r.join(',')).join('\n') + '\n';
}

/** Spectrum CSV with bin index, cycles/sample, Hz, magnitude and phase. */
export function exportSpectrumCSV(samples, sampleRate) {
  const { real, imag } = fftReal(samples);
  const n = real.length;
  const rows = [['bin', 'cycles_per_sample', 'hz', 'magnitude', 'phase_rad']];
  const half = Math.floor(n / 2) + 1;
  for (let k = 0; k < half; k++) {
    rows.push([String(k), (k / n).toFixed(8), (k * sampleRate / n).toFixed(4),
      Math.hypot(real[k], imag[k]).toFixed(8), Math.atan2(imag[k], real[k]).toFixed(8)]);
  }
  return rows.join('\n') + '\n';
}

/** Full experiment snapshot. Pure data, no functions, no browser globals. */
export function exportExperimentJSON(experiment) {
  const { config, coeffs, bode, spectrum, diagnostics } = experiment;
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    generator: 'fft-filter-bench',
    note: 'Synthetic benchmark stimulus and computed DSP results. No measured hardware data.',
    config,
    coefficients: coeffs,
    stability: biquadStability(coeffs),
    diagnostics,
    bode: {
      freq: Array.from(bode.freq), mag: Array.from(bode.mag),
      phase: Array.from(bode.phase), grpDelay: Array.from(bode.grpDelay)
    },
    spectrum: spectrum ? { bins: Array.from(spectrum.bins), mag: Array.from(spectrum.mag) } : null
  }, null, 2);
}

/** Minimal 16-bit mono PCM WAV (RIFF/WAVE), returned as a Uint8Array. */
export function exportWAV(samples, sampleRate = 48000) {
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 0xFFFFFFFF) {
    throw new RangeError(`sampleRate must be an integer in [1, 4294967295], got ${sampleRate}`);
  }
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(samples[i])) throw new RangeError(`sample ${i} is not finite`);
  }
  const buffer = new ArrayBuffer(44 + n * 2);
  const view = new DataView(buffer);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const v = clamp(samples[i], -1, 1);
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  return new Uint8Array(buffer);
}

/* -------------------------------------------------------------------------- */
/* SVG rendering (also used by the offline snapshot generator)                */
/* -------------------------------------------------------------------------- */

export function renderPoleZeroSVG(data, width = 400, height = 400) {
  const cx = width / 2, cy = height / 2, scale = Math.min(width, height) * 0.4;
  let svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Pole zero plot">\n`;
  svg += `  <title>Pole-zero plane</title><desc>Zeros as circles, poles as crosses, dashed unit circle.</desc>\n`;
  svg += `  <rect width="${width}" height="${height}" fill="#10182a"/>\n`;
  for (let r = 0.25; r <= 1.5; r += 0.25) svg += `  <circle cx="${cx}" cy="${cy}" r="${r * scale}" fill="none" stroke="#26344f" stroke-width="0.5"/>\n`;
  svg += `  <line x1="0" y1="${cy}" x2="${width}" y2="${cy}" stroke="#3b4a68" stroke-width="1"/>\n`;
  svg += `  <line x1="${cx}" y1="0" x2="${cx}" y2="${height}" stroke="#3b4a68" stroke-width="1"/>\n`;
  svg += `  <circle cx="${cx}" cy="${cy}" r="${scale}" fill="none" stroke="#4ade80" stroke-width="2" stroke-dasharray="4,4"/>\n`;
  for (const z of data.zeros) {
    svg += `  <circle cx="${cx + z.x * scale}" cy="${cy - z.y * scale}" r="8" fill="none" stroke="#0ff" stroke-width="2"/>\n`;
  }
  for (const p of data.poles) {
    const x = cx + p.x * scale, y = cy - p.y * scale, s = 8;
    svg += `  <line x1="${x - s}" y1="${y - s}" x2="${x + s}" y2="${y + s}" stroke="#f00" stroke-width="2"/>\n`;
    svg += `  <line x1="${x + s}" y1="${y - s}" x2="${x - s}" y2="${y + s}" stroke="#f00" stroke-width="2"/>\n`;
  }
  return svg + '</svg>';
}

function bodeSVG(bode, key, color, label, width = 600, height = 300, fixedRange) {
  const margin = { top: 20, right: 20, bottom: 40, left: 62 };
  const plotW = width - margin.left - margin.right, plotH = height - margin.top - margin.bottom;
  const values = Array.from(bode[key]);
  let min = fixedRange ? fixedRange[0] : Math.min(...values);
  let max = fixedRange ? fixedRange[1] : Math.max(...values);
  if (!Number.isFinite(min) || !Number.isFinite(max)) { min = -1; max = 1; }
  else if (max - min < EPS) { min -= 1; max += 1; }
  const range = max - min;
  let svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}">\n`;
  svg += `  <title>${label}</title><desc>Biquad response versus normalized frequency.</desc>\n`;
  svg += `  <rect width="${width}" height="${height}" fill="#10182a"/>\n`;
  for (let t = 0; t <= 1.0001; t += 0.25) {
    const y = margin.top + plotH * (1 - t);
    svg += `  <line x1="${margin.left}" y1="${y}" x2="${width - margin.right}" y2="${y}" stroke="#26344f" stroke-width="0.5"/>\n`;
    svg += `  <text x="${margin.left - 6}" y="${y + 4}" text-anchor="end" fill="#8296b4" font-size="10">${(min + t * range).toFixed(1)}</text>\n`;
  }
  for (let f = 0; f <= 1.0001; f += 0.1) {
    const x = margin.left + plotW * f;
    svg += `  <line x1="${x}" y1="${margin.top}" x2="${x}" y2="${height - margin.bottom}" stroke="#26344f" stroke-width="0.5"/>\n`;
  }
  svg += `  <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" stroke="#3b4a68"/>\n`;
  svg += `  <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" stroke="#3b4a68"/>\n`;
  const points = [];
  let broken = true;
  for (let i = 0; i < bode.freq.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) { broken = true; continue; }
    const x = margin.left + plotW * bode.freq[i];
    const y = margin.top + plotH * (1 - (v - min) / range);
    points.push((broken ? 'M ' : 'L ') + `${x.toFixed(2)} ${y.toFixed(2)}`);
    broken = false;
  }
  svg += `  <path d="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>\n`;
  svg += `  <text x="${width / 2}" y="${height - 6}" text-anchor="middle" fill="#a9bcd8" font-size="11">Normalized frequency (x PI rad/sample)</text>\n`;
  svg += `  <text x="14" y="${margin.top + plotH / 2}" text-anchor="middle" fill="#a9bcd8" font-size="11" transform="rotate(-90, 14, ${margin.top + plotH / 2})">${label}</text>\n`;
  return svg + '</svg>';
}

export function renderBodeMagSVG(bode, width = 600, height = 300) {
  return bodeSVG(bode, 'mag', '#0f0', 'Magnitude (dB)', width, height);
}
export function renderBodePhaseSVG(bode, width = 600, height = 300) {
  return bodeSVG(bode, 'phase', '#0ff', 'Phase (rad)', width, height);
}
export function renderBodeGroupDelaySVG(bode, width = 600, height = 300) {
  // Group delay diverges at transmission zeros, so clamp for display only.
  const clamped = { freq: bode.freq, grpDelay: Array.from(bode.grpDelay, v => clamp(v, -100, 100)) };
  return bodeSVG(clamped, 'grpDelay', '#ff0', 'Group delay (samples)', width, height);
}

/* -------------------------------------------------------------------------- */
/* Phase unwrapping and FIR response analysis                                 */
/* -------------------------------------------------------------------------- */

/**
 * Unwrap a wrapped phase sequence (radians). Each step is wrapped into
 * (-PI, PI] and accumulated, so 2*PI jumps disappear. Returns a new array;
 * length zero returns an empty Float64Array.
 */
export function unwrapPhase(phases) {
  const n = phases.length;
  const out = new Float64Array(n);
  if (!n) return out;
  out[0] = phases[0];
  for (let i = 1; i < n; i++) {
    let d = phases[i] - phases[i - 1];
    d -= TAU * Math.floor(d / TAU + 0.5);
    out[i] = out[i - 1] + d;
  }
  return out;
}

/**
 * Full FIR frequency response: magnitude, wrapped phase and analytic group
 * delay in samples. H(e^jw) = sum h_k e^(-jwk). At an exact transmission
 * zero the analytic delay is 0/0, so the value at a nearby frequency is
 * returned instead of NaN (same convention as biquadFrequencyResponse).
 */
export function firFrequencyResponseEx(coefficients, w) {
  for (let i = 0; i < coefficients.length; i++) {
    if (!Number.isFinite(coefficients[i])) throw new RangeError('fir coefficients must be finite');
  }
  const parts = ww => {
    let br = 0, bi = 0, dbr = 0, dbi = 0;
    for (let k = 0; k < coefficients.length; k++) {
      const c = Math.cos(k * ww), s = -Math.sin(k * ww);
      br += coefficients[k] * c;
      bi += coefficients[k] * s;
      dbr += -k * coefficients[k] * c;
      dbi += -k * coefficients[k] * s;
    }
    return { br, bi, dbr, dbi, b2: br * br + bi * bi };
  };
  const delayFrom = p => -(p.dbr * p.br + p.dbi * p.bi) / p.b2;
  const p = parts(w);
  const magnitude = Math.sqrt(p.b2);
  const phase = Math.atan2(p.bi, p.br);
  let groupDelay;
  if (p.b2 < 1e-24) {
    // Same one-sided limit convention as the biquad response, implemented
    // without recursion so an all-zero FIR cannot overflow the call stack.
    const h = 1e-5;
    const nearW = clamp(w + (w < PI * 0.5 ? h : -h), 0, PI);
    const near = parts(nearW);
    groupDelay = near.b2 >= 1e-24 && Number.isFinite(delayFrom(near)) ? delayFrom(near) : 0;
  } else {
    groupDelay = delayFrom(p);
  }
  return { magnitude, phase, groupDelay };
}

/** FIR Bode sweep mirroring biquadBode, with both wrapped and unwrapped phase. */
export function firBode(coefficients, nPoints = 512) {
  if (!Number.isInteger(nPoints) || nPoints < 2) throw new RangeError('nPoints must be >= 2');
  const freq = new Float64Array(nPoints), mag = new Float64Array(nPoints);
  const phase = new Float64Array(nPoints), grpDelay = new Float64Array(nPoints);
  for (let i = 0; i < nPoints; i++) {
    const w = PI * i / (nPoints - 1);
    freq[i] = w / PI;
    const r = firFrequencyResponseEx(coefficients, w);
    mag[i] = linearToDb(r.magnitude);
    phase[i] = r.phase;
    grpDelay[i] = r.groupDelay;
  }
  return { freq, mag, phase, phaseUnwrapped: unwrapPhase(phase), grpDelay };
}

/* -------------------------------------------------------------------------- */
/* Polynomial roots and FIR z-plane analysis                                  */
/* -------------------------------------------------------------------------- */

function hornerComplex(a, zr, zi) {
  // Evaluate a real polynomial (descending powers) at complex z.
  let pr = a[0], pi = 0;
  for (let j = 1; j < a.length; j++) {
    const tr = pr * zr - pi * zi + a[j];
    pi = pr * zi + pi * zr;
    pr = tr;
  }
  return { real: pr, imag: pi };
}

function csqrt(re, im) {
  const mag = Math.hypot(re, im);
  if (mag === 0) return { real: 0, imag: 0 };
  const s = Math.sqrt((mag + Math.abs(re)) / 2);
  if (re >= 0) return { real: s, imag: im / (2 * s) };
  return { real: Math.abs(im) / (2 * s), imag: (im < 0 ? -1 : 1) * s };
}

/**
 * One Laguerre step for a complex-coefficient polynomial stored in parallel
 * real/imag arrays (descending powers, degree m). Laguerre converges
 * cubically and stays robust on clustered unit-circle roots where
 * Durand-Kerner diverges.
 */
function laguerreRoot(ar, ai, m, guess, tol, maxIter) {
  let xr = guess.real, xi = guess.imag;
  for (let iter = 0; iter < maxIter; iter++) {
    // Horner pass: b = p(z), d = p'(z), f = p''(z)/2, with a rounding bound.
    let br = ar[0], bi = ai[0], dr = 0, di = 0, fr = 0, fi = 0;
    let err = Math.hypot(br, bi);
    const abx = Math.hypot(xr, xi);
    for (let j = 1; j <= m; j++) {
      let tr = fr * xr - fi * xi + dr, ti = fr * xi + fi * xr + di; fr = tr; fi = ti;
      tr = dr * xr - di * xi + br; ti = dr * xi + di * xr + bi; dr = tr; di = ti;
      tr = br * xr - bi * xi + ar[j]; ti = br * xi + bi * xr + ai[j]; br = tr; bi = ti;
      err = Math.hypot(br, bi) + abx * err;
    }
    err *= 1e-15 * (m + 1);
    if (Math.hypot(br, bi) <= 20 * err) return { z: { real: xr, imag: xi }, ok: true, iterations: iter + 1 };
    // G = p'/p, H = G^2 - p''/p
    const den = br * br + bi * bi;
    const gr = (dr * br + di * bi) / den, gi = (di * br - dr * bi) / den;
    const g2r = gr * gr - gi * gi, g2i = 2 * gr * gi;
    const fbr = (fr * br + fi * bi) / den, fbi = (fi * br - fr * bi) / den;
    const hr = g2r - 2 * fbr, hi = g2i - 2 * fbi;
    const sq = csqrt((m - 1) * (m * hr - g2r), (m - 1) * (m * hi - g2i));
    const p1r = gr + sq.real, p1i = gi + sq.imag;
    const p2r = gr - sq.real, p2i = gi - sq.imag;
    const [denR, denI] = (p1r * p1r + p1i * p1i >= p2r * p2r + p2i * p2i) ? [p1r, p1i] : [p2r, p2i];
    const d2 = denR * denR + denI * denI;
    let dxr, dxi;
    if (d2 < 1e-30) { dxr = 1e-3 * Math.cos(iter); dxi = 1e-3 * Math.sin(iter); }
    else { dxr = m * denR / d2; dxi = -m * denI / d2; }
    const nxr = xr - dxr, nxi = xi - dxi;
    const small = Math.abs(nxr - xr) <= tol * Math.max(1, Math.abs(nxr)) &&
      Math.abs(nxi - xi) <= tol * Math.max(1, Math.abs(nxi));
    xr = nxr; xi = nxi;
    if (small) return { z: { real: xr, imag: xi }, ok: true, iterations: iter + 1 };
    // Occasional fractional step breaks periodic stalls.
    if (iter % 10 === 9) { xr += dxr * 0.2; xi += dxi * 0.2; }
  }
  return { z: { real: xr, imag: xi }, ok: false, iterations: maxIter };
}

/** Backward error of z against a: |P(z)| / sum_j |a_j| |z|^j. Certified ~1e-15. */
function polyBackwardError(a, zr, zi) {
  const zm = Math.max(Math.hypot(zr, zi), 1e-300);
  let pr = a[0], pi = 0, nrm = Math.abs(a[0]);
  for (let j = 1; j < a.length; j++) {
    const tr = pr * zr - pi * zi + a[j];
    pi = pr * zi + pi * zr;
    pr = tr;
    nrm = nrm * zm + Math.abs(a[j]);
  }
  return Math.hypot(pr, pi) / Math.max(nrm, 1e-300);
}

/**
 * Diagonal-similarity balancing of a square matrix in place. Reduces the
 * norm disparity between rows and columns so the QR iteration resolves
 * clustered eigenvalues more accurately (NR balanc, radix 2).
 */
function balanceMatrix(h, n) {
  let anotherPass = true;
  for (let it = 0; anotherPass && it < 5; it++) {
    anotherPass = false;
    for (let i = 0; i < n; i++) {
      let r = 0, c = 0;
      for (let j = 0; j < n; j++) {
        if (j !== i) { c += Math.abs(h[j][i]); r += Math.abs(h[i][j]); }
      }
      if (c === 0 || r === 0) continue;
      let g = r / 2, f = 1;
      const s = c + r;
      while (c < g) { f *= 2; c *= 4; }
      g = r * 2;
      while (c > g) { f /= 2; c /= 4; }
      if ((c + r) / f < 0.95 * s) {
        anotherPass = true;
        const inv = 1 / f;
        for (let j = 0; j < n; j++) h[i][j] *= inv;
        for (let j = 0; j < n; j++) h[j][i] *= f;
      }
    }
  }
}

/**
 * Eigenvalues of a real upper-Hessenberg matrix via the Francis
 * double-shift QR iteration (NR hqr, 0-indexed). Fills wr/wi and returns
 * whether the iteration exhausted its budget before full deflation.
 */
function hqrEigen(h, n, wr, wi) {
  let anorm = 0;
  for (let i = 0; i < n; i++)
    for (let j = Math.max(i - 1, 0); j < n; j++) anorm += Math.abs(h[i][j]);
  let nn = n - 1;
  let t = 0;
  let totalIts = 0;
  const maxIts = n * 60 + 200;
  while (nn >= 0) {
    let its = 0;
    let l = 0;
    do {
      for (l = nn; l >= 1; l--) {
        let s = Math.abs(h[l - 1][l - 1]) + Math.abs(h[l][l]);
        if (s === 0) s = anorm;
        if (Math.abs(h[l][l - 1]) + s === s) break;
      }
      let x = h[nn][nn];
      if (l === nn) {
        wr[nn] = x + t;
        wi[nn] = 0;
        nn--;
      } else {
        let y = h[nn - 1][nn - 1];
        let w = h[nn][nn - 1] * h[nn - 1][nn];
        if (l === nn - 1) {
          const p = 0.5 * (y - x);
          const q = p * p + w;
          const z = Math.sqrt(Math.abs(q));
          const xx = x + t;
          if (q >= 0) {
            const zz = p + (p < 0 ? -z : z);
            wr[nn - 1] = wr[nn] = xx + zz;
            if (zz !== 0) wr[nn] = xx - w / zz;
            wi[nn - 1] = wi[nn] = 0;
          } else {
            wr[nn - 1] = wr[nn] = xx + p;
            wi[nn - 1] = -z;
            wi[nn] = z;
          }
          nn -= 2;
        } else {
          if (its === 10 || its === 20) {
            // Rare exceptional shift to break stagnation.
            t += x;
            for (let i = 0; i <= nn; i++) h[i][i] -= x;
            const s = Math.abs(h[nn][nn - 1]) + Math.abs(h[nn - 1][nn - 2]);
            y = x = 0.75 * s;
            w = -0.4375 * s * s;
          }
          its++;
          totalIts++;
          if (totalIts > maxIts) return false;
          let m;
          let p = 0, q = 0, r = 0;
          for (m = nn - 2; m >= l; m--) {
            const z = h[m][m];
            r = x - z;
            let s = y - z;
            p = (r * s - w) / h[m + 1][m] + h[m][m + 1];
            q = h[m + 1][m + 1] - z - r - s;
            r = h[m + 2][m + 1];
            s = Math.abs(p) + Math.abs(q) + Math.abs(r);
            p /= s;
            q /= s;
            r /= s;
            if (m === l) break;
            const u = Math.abs(h[m][m - 1]) * (Math.abs(q) + Math.abs(r));
            const v = Math.abs(p) * (Math.abs(h[m - 1][m - 1]) + Math.abs(z) + Math.abs(h[m + 1][m + 1]));
            if (u + v === v) break;
          }
          for (let i = m; i <= nn - 2; i++) {
            h[i + 2][i] = 0;
            if (i !== m) h[i + 2][i - 1] = 0;
          }
          for (let k = m; k <= nn - 1; k++) {
            let xAbs = 0;
            if (k !== m) {
              p = h[k][k - 1];
              q = h[k + 1][k - 1];
              r = k !== nn - 1 ? h[k + 2][k - 1] : 0;
              xAbs = Math.abs(p) + Math.abs(q) + Math.abs(r);
              if (xAbs !== 0) { p /= xAbs; q /= xAbs; r /= xAbs; }
            }
            const s = (p < 0 ? -1 : 1) * Math.sqrt(p * p + q * q + r * r);
            if (s !== 0) {
              if (k === m) {
                if (l !== m) h[k][k - 1] = -h[k][k - 1];
              } else {
                h[k][k - 1] = -s * xAbs;
              }
              p += s;
              const xs = p / s;
              const ys = q / s;
              const zs = r / s;
              q /= p;
              r /= p;
              for (let j = k; j <= nn; j++) {
                let pp = h[k][j] + q * h[k + 1][j];
                if (k !== nn - 1) {
                  pp += r * h[k + 2][j];
                  h[k + 2][j] -= pp * zs;
                }
                h[k + 1][j] -= pp * ys;
                h[k][j] -= pp * xs;
              }
              const mmin = nn < k + 3 ? nn : k + 3;
              for (let i = l; i <= mmin; i++) {
                let pp = xs * h[i][k] + ys * h[i][k + 1];
                if (k !== nn - 1) {
                  pp += zs * h[i][k + 2];
                  h[i][k + 2] -= pp * r;
                }
                h[i][k + 1] -= pp * q;
                h[i][k] -= pp;
              }
            }
          }
        }
      }
    } while (l < nn - 1);
  }
  return true;
}

/**
 * All roots of the monic-degree-n real polynomial via eigenvalues of its
 * companion matrix. Always returns exactly n roots; no seeding or
 * deflation, so clustered unit-circle spectra stay resolved.
 */
function companionRoots(a, n) {
  const h = [];
  for (let i = 0; i < n; i++) h.push(new Float64Array(n));
  const a0 = a[0];
  for (let j = 0; j < n; j++) h[0][j] = -a[j + 1] / a0;
  for (let i = 1; i < n; i++) h[i][i - 1] = 1;
  balanceMatrix(h, n);
  const wr = new Float64Array(n), wi = new Float64Array(n);
  const converged = hqrEigen(h, n, wr, wi);
  const roots = [];
  for (let i = 0; i < n; i++) roots.push({ real: wr[i], imag: wi[i] });
  return { roots, converged };
}

/**
 * Roots of a real polynomial a[0] z^n + a[1] z^(n-1) + ... + a[n].
 *
 * Degrees 1 and 2 use closed forms; higher degrees use companion-matrix
 * eigenvalues (balanced Francis double-shift QR), then a Laguerre polish
 * against the original polynomial. Every returned root is scored by its
 * backward error |P(z)| / sum|a_j||z|^j; converged is true only when the
 * worst root is below 1e-8. Roots are always returned, certified or not,
 * so callers can draw an approximate diagram and label it honestly.
 */
export function polyRoots(coefficients, options = {}) {
  const maxIter = options.maxIter ?? 150;
  const tol = options.tol ?? 1e-13;
  const roots = [];
  let a = Array.from(coefficients, v => {
    if (!Number.isFinite(v)) throw new RangeError('polynomial coefficients must be finite');
    return v;
  });
  while (a.length > 1 && a[0] === 0) a.shift();
  let originRoots = 0;
  while (a.length > 1 && a[a.length - 1] === 0) { a.pop(); originRoots++; }
  for (let i = 0; i < originRoots; i++) roots.push({ real: 0, imag: 0 });
  const n = a.length - 1;
  if (n === 0) return { roots, converged: true, maxResidual: 0, iterations: 0 };
  if (n === 1) {
    roots.push({ real: -a[1] / a[0], imag: 0 });
    return { roots, converged: true, maxResidual: 0, iterations: 0 };
  }
  const lead = a[0];
  a = a.map(v => v / lead);
  if (n === 2) {
    roots.push(...quadraticRoots(1, a[1], a[2]));
    return { roots, converged: true, maxResidual: 0, iterations: 0 };
  }
  let { roots: eigRoots, converged } = companionRoots(a, n);
  let iterations = 0;
  // Polish each eigenvalue with Laguerre on the original polynomial.
  const ar = Float64Array.from(a), ai = new Float64Array(a.length);
  for (const root of eigRoots) {
    if (!Number.isFinite(root.real) || !Number.isFinite(root.imag)) { converged = false; continue; }
    const res = laguerreRoot(ar, ai, n, root, tol, maxIter);
    iterations += res.iterations || maxIter;
    if (res.ok) { root.real = res.z.real; root.imag = res.z.imag; }
  }
  let maxResidual = 0;
  for (const r of eigRoots) {
    const beta = polyBackwardError(a, r.real, r.imag);
    if (!Number.isFinite(beta) || beta > 1e-8) converged = false;
    if (Number.isFinite(beta)) maxResidual = Math.max(maxResidual, beta);
  }
  roots.push(...eigRoots);
  return { roots, converged, maxResidual, iterations };
}

/* -------------------------------------------------------------------------- */
/* Symmetric FIR z-plane roots: exact 1-D scans for the structured roots,    */
/* companion-QR for the rest, snap-to-scan repair for uncertified roots.     */
/* -------------------------------------------------------------------------- */

/** Real amplitude A(w) of a type-I (odd length, symmetric) FIR. */
function firAmplitude(coefficients, w) {
  const K = (coefficients.length - 1) / 2;
  let a = coefficients[K];
  for (let k = 0; k < K; k++) a += 2 * coefficients[k] * Math.cos((K - k) * w);
  return a;
}

function firAmplitudeDeriv(coefficients, w) {
  const K = (coefficients.length - 1) / 2;
  let d = 0;
  for (let k = 0; k < K; k++) d += -2 * coefficients[k] * (K - k) * Math.sin((K - k) * w);
  return d;
}

function polyEvalReal(a, x) {
  let p = a[0];
  for (let i = 1; i < a.length; i++) p = p * x + a[i];
  return p;
}

function polyDerivReal(a, x) {
  let p = 0;
  const n = a.length - 1;
  for (let i = 0; i < n; i++) p = p * x + a[i] * (n - i);
  return p;
}

/**
 * Unit-circle zero angles of a type-I FIR: sign changes of A(w) on (0, PI)
 * refined by bisection plus Newton on the analytic derivative. A zero at
 * w = 0 or PI (z = 1 or -1) is reported when |A| vanishes there.
 */
function scanCircleRoots(coefficients, nScan = 8192) {
  const wRoots = [];
  let prevW = 0, prevY = firAmplitude(coefficients, 0);
  const h = coefficients;
  for (let i = 1; i <= nScan; i++) {
    const w = PI * i / nScan;
    const y = firAmplitude(h, w);
    if (Number.isFinite(y) && Number.isFinite(prevY) && y * prevY < 0) {
      let a = prevW, b = w, fa = prevY, mid = (a + b) / 2;
      for (let it = 0; it < 80; it++) {
        mid = (a + b) / 2;
        const fm = firAmplitude(h, mid);
        if (fm === 0 || (b - a) < 1e-14) break;
        if (fa * fm < 0) b = mid; else { a = mid; fa = fm; }
      }
      for (let it = 0; it < 12; it++) {
        const d = firAmplitudeDeriv(h, mid);
        if (!Number.isFinite(d) || d === 0) break;
        const step = firAmplitude(h, mid) / d;
        mid -= step;
        if (Math.abs(step) < 1e-15) break;
      }
      wRoots.push(clamp(mid, 0, PI));
    }
    prevW = w;
    prevY = y;
  }
  return wRoots;
}

/**
 * Real roots of P(x) = h[0] x^M + ... + h[M] with |x| > 1, found by a
 * log-spaced sign-change scan on (1, e^5] for both signs. Reciprocal
 * partners 1/x follow automatically for symmetric taps.
 */
function scanRealAxisRoots(coefficients, nScan = 4096) {
  const roots = [];
  for (const sign of [1, -1]) {
    let prevX = 1, prevY = polyEvalReal(coefficients, sign);
    for (let i = 1; i <= nScan; i++) {
      const x = Math.exp(5 * i / nScan);
      const y = polyEvalReal(coefficients, sign * x);
      if (Number.isFinite(y) && Number.isFinite(prevY) && y * prevY < 0) {
        let a = prevX, b = x, fa = prevY, mid = (a + b) / 2;
        for (let it = 0; it < 80; it++) {
          mid = (a + b) / 2;
          const fm = polyEvalReal(coefficients, sign * mid);
          if (fm === 0 || (b - a) < 1e-14 * mid) break;
          if (fa * fm < 0) b = mid; else { a = mid; fa = fm; }
        }
        for (let it = 0; it < 12; it++) {
          const d = sign * polyDerivReal(coefficients, sign * mid);
          if (!Number.isFinite(d) || d === 0) break;
          const step = polyEvalReal(coefficients, sign * mid) / d;
          mid -= step;
          if (Math.abs(step) < 1e-15 * mid) break;
        }
        roots.push(sign * mid);
      }
      prevX = x;
      prevY = y;
    }
  }
  return roots;
}

/**
 * Structured root candidates for a type-I FIR: unit-circle conjugate
 * pairs from the A(w) scan, endpoint roots at z = +/-1, and real
 * reciprocal pairs from the P(x) scan on |x| > 1.
 */
function firStructuredRoots(coefficients) {
  const h = coefficients;
  const out = [];
  for (const w of scanCircleRoots(h)) {
    out.push({ real: Math.cos(w), imag: Math.sin(w) });
    out.push({ real: Math.cos(w), imag: -Math.sin(w) });
  }
  const hMax = Math.max(1e-300, ...h.map(v => Math.abs(v)));
  if (Math.abs(firAmplitude(h, 0)) < 1e-8 * hMax) {
    out.push({ real: 1, imag: 0 }, { real: 1, imag: 0 });
  }
  if (Math.abs(firAmplitude(h, PI)) < 1e-8 * hMax) {
    out.push({ real: -1, imag: 0 }, { real: -1, imag: 0 });
  }
  for (const x of scanRealAxisRoots(h)) {
    out.push({ real: x, imag: 0 });
    out.push({ real: 1 / x, imag: 0 });
  }
  return out;
}

/**
 * Zeros of the FIR transfer function H(z) = sum h_k z^-k. Multiplying by
 * z^(M-1) turns h into a plain polynomial in descending powers, so the
 * zeros are exactly the roots of h. Poles sit at the origin with
 * multiplicity M-1, which is why every FIR is BIBO stable.
 *
 * Roots come from companion-matrix eigenvalues (always exactly M-1 of
 * them), each polished by Laguerre on the original taps and scored by
 * backward error. For type-I symmetric designs, any root that stays
 * uncertified is snapped to the nearest structured candidate (unit-circle
 * pair or real reciprocal pair) when one lies close enough; the
 * converged flag reports whether every final root is certified.
 */
export function firPoleZero(coefficients, options = {}) {
  const taps = coefficients.length;
  if (!Number.isInteger(taps) || taps < 1) throw new RangeError('coefficients must be a nonempty array');
  for (const v of coefficients) {
    if (!Number.isFinite(v)) throw new RangeError('fir coefficients must be finite');
  }
  const h = Array.from(coefficients);
  const M = taps - 1;
  const symErr = firSymmetryError(h);
  const maxH = Math.max(...h.map(v => Math.abs(v)), 1e-300);
  const isType1 = taps >= 3 && taps % 2 === 1 && symErr <= 1e-8 * maxH;
  // Edge taps below ~1e-12 of the peak are numerically zero: each leading
  // one pushes a root out to ~1/|h0| (unrepresentable, off every plot), and
  // each trailing one contributes a genuine z = 0 root. Snap them to exact
  // zero so the strip logic counts roots consistently.
  const hSnap = h.map(v => (Math.abs(v) <= EPS * maxH ? 0 : v));
  let lead = 0;
  while (lead < M && hSnap[lead] === 0) lead++;
  const hEff = hSnap.slice(lead);
  const expectedFinite = hEff.length - 1;
  const res = polyRoots(hEff, options);
  const zeros = res.roots;
  let converged = res.converged;
  // Certification pass: backward error per root, then scan-snap repairs.
  let betas = zeros.map(z => polyBackwardError(hSnap, z.real, z.imag));
  let uncertified = betas.filter(b => !Number.isFinite(b) || b > 1e-10).length;
  if (isType1 && uncertified > 0) {
    const cands = firStructuredRoots(hSnap);
    const used = new Set();
    for (let i = 0; i < zeros.length; i++) {
      if (Number.isFinite(betas[i]) && betas[i] <= 1e-10) continue;
      let best = -1, bd = 0.05;
      for (let j = 0; j < cands.length; j++) {
        if (used.has(j)) continue;
        const d = Math.hypot(zeros[i].real - cands[j].real, zeros[i].imag - cands[j].imag);
        if (d < bd) { bd = d; best = j; }
      }
      if (best >= 0) {
        zeros[i] = { real: cands[best].real, imag: cands[best].imag };
        used.add(best);
        betas[i] = polyBackwardError(hSnap, zeros[i].real, zeros[i].imag);
      }
    }
    uncertified = betas.filter(b => !Number.isFinite(b) || b > 1e-10).length;
  }
  const finite = zeros.every(z => Number.isFinite(z.real) && Number.isFinite(z.imag));
  if (!finite || zeros.length !== expectedFinite || uncertified > 0) converged = false;
  const maxResidual = Math.max(0, ...betas.map(b => (Number.isFinite(b) ? b : Infinity)));
  return {
    zeros,
    poles: [{ real: 0, imag: 0 }],
    poleMultiplicity: Math.max(0, M),
    converged,
    method: 'companion-qr',
    maxResidual,
    uncertified,
    expectedFinite,
    droppedRoots: lead
  };
}

/** Maximum |h[k] - h[M-1-k]|: the linear-phase symmetry error of the taps. */
export function firSymmetryError(coefficients) {
  let max = 0;
  const m = coefficients.length - 1;
  for (let k = 0; k < coefficients.length; k++) {
    max = Math.max(max, Math.abs(coefficients[k] - coefficients[m - k]));
  }
  return max;
}

/** FIR stability summary. BIBO stable by construction; poles only at z = 0. */
export function firStability(coefficients, options = {}) {
  const pz = firPoleZero(coefficients, options);
  const radii = pz.zeros.map(z => Math.hypot(z.real, z.imag));
  const maxZeroRadius = radii.length ? Math.max(...radii) : 0;
  return {
    stable: true,
    maxPoleRadius: 0,
    poleMultiplicity: pz.poleMultiplicity,
    zeros: pz.zeros,
    maxZeroRadius,
    minPhase: radii.every(r => r <= 1 + 1e-9),
    symmetryError: firSymmetryError(coefficients),
    converged: pz.converged,
    maxResidual: pz.maxResidual
  };
}

/* -------------------------------------------------------------------------- */
/* Spec-mask compliance verification                                          */
/* -------------------------------------------------------------------------- */

// One transition-edge measurement: scanning outward from the passband edge in
// direction `dir`, find the last frequency inside the ripple bound and the
// first frequency at or below -attenDb. Width is their separation; Infinity
// when the sweep never reaches the stopband level.
function measureTransition(freq, mag, edgeFreq, rippleDb, attenDb, dir) {
  const n = freq.length;
  let i = 0;
  if (dir > 0) { while (i < n && freq[i] < edgeFreq) i++; }
  else { i = n - 1; while (i >= 0 && freq[i] > edgeFreq) i--; }
  // The passband edge itself is the width's origin even when the response is
  // already below the ripple bound there.
  let fPass = edgeFreq, fStop = NaN;
  let prevF = NaN, prevM = NaN;
  while (i >= 0 && i < n) {
    const f = freq[i], m = mag[i];
    if (!Number.isFinite(m)) break;
    if (m >= -rippleDb) fPass = f;
    if (m <= -attenDb) {
      // Interpolate between this sample and the previous one.
      if (Number.isFinite(prevF) && prevM > -attenDb && m < prevM) {
        const t = (-attenDb - prevM) / (m - prevM);
        fStop = prevF + t * (f - prevF);
      } else fStop = f;
      break;
    }
    prevF = f; prevM = m;
    i += dir;
  }
  return { fPass, fStop, width: Number.isFinite(fStop) ? Math.abs(fStop - fPass) : Infinity };
}

/** Sampled mask check; extras.evaluateMagnitudeDb evaluates missing exact edges on the sweep axis. */
export function specMaskCheck(sweep, spec, extras = {}) {
  let { freq, mag } = sweep;
  if (!freq || !mag || freq.length !== mag.length || freq.length < 2) {
    throw new RangeError('sweep must provide equal-length freq and mag arrays');
  }
  for (let i = 0; i < freq.length; i++) {
    if (!Number.isFinite(freq[i])) throw new RangeError(`sweep.freq[${i}] is not finite`);
    if (i > 0 && freq[i] <= freq[i - 1]) throw new RangeError('sweep.freq must be strictly increasing');
  }
  const pb = spec.passband, sbList = spec.stopbands || [];
  if (!Array.isArray(pb) || pb.length !== 2 || !(pb[0] < pb[1])) {
    throw new RangeError('spec.passband must be [lo, hi] with lo < hi');
  }
  const rippleSpec = Number(spec.rippleDb), attenSpec = Number(spec.attenDb);
  const widthSpec = Number(spec.transitionWidth);
  for (const [v, name] of [[rippleSpec, 'rippleDb'], [attenSpec, 'attenDb'], [widthSpec, 'transitionWidth']]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`spec.${name} must be a finite nonnegative number`);
  }
  if (!Array.isArray(sbList)) throw new RangeError('spec.stopbands must be an array');
  const validBand = band => Array.isArray(band) && band.length === 2 &&
    band.every(Number.isFinite) && band[0] < band[1];
  const samples = new Map();
  for (let i = 0; i < freq.length; i++) {
    if (!Number.isFinite(mag[i])) throw new RangeError(`sweep.mag[${i}] is not finite`);
    samples.set(freq[i], mag[i]);
  }
  const evaluate = extras.evaluateMagnitudeDb;
  if (evaluate !== undefined && typeof evaluate !== 'function') throw new TypeError('evaluateMagnitudeDb must be a function');
  if (evaluate) {
    for (const band of [pb, ...sbList].filter(validBand)) {
      for (const edge of band) {
        if (samples.has(edge) || edge < freq[0] || edge > freq[freq.length - 1]) continue;
        const value = evaluate(edge);
        if (!Number.isFinite(value)) throw new RangeError('band edge magnitude must be finite');
        samples.set(edge, value);
      }
    }
    const points = [...samples].sort((a, b) => a[0] - b[0]);
    freq = points.map(point => point[0]);
    mag = points.map(point => point[1]);
  }
  const measureBand = range => {
    const valid = validBand(range);
    let minDb = Infinity, maxDb = -Infinity, sampleCount = 0;
    if (valid) {
      for (const [f, value] of samples) {
        if (f >= range[0] && f <= range[1]) {
          minDb = Math.min(minDb, value); maxDb = Math.max(maxDb, value); sampleCount++;
        }
      }
    }
    const edgesSampled = valid && range.every(edge => samples.has(edge));
    return { range, sampleCount, edgesSampled, verified: sampleCount > 0 && edgesSampled, minDb, maxDb };
  };
  const passband = measureBand(pb);
  const stopbands = sbList.map(measureBand);
  const sbUnverifiable = stopbands.length === 0 || stopbands.some(band => !band.verified);
  const pbMin = passband.minDb, pbMax = passband.maxDb;
  const sbMax = sbUnverifiable ? Infinity : Math.max(...stopbands.map(band => band.maxDb));
  const measuredRipple = passband.verified ? pbMax - pbMin : Infinity;
  passband.pass = passband.verified && measuredRipple <= rippleSpec + 1e-9;
  for (const band of stopbands) band.pass = band.verified && band.maxDb <= -attenSpec + 1e-9;
  const transitions = [];
  for (const sb of sbList.filter(validBand)) {
    if (sb[0] >= pb[1]) {
      transitions.push({ edge: 'upper', ...measureTransition(freq, mag, pb[1], rippleSpec, attenSpec, +1) });
    }
    if (sb[1] <= pb[0]) {
      transitions.push({ edge: 'lower', ...measureTransition(freq, mag, pb[0], rippleSpec, attenSpec, -1) });
    }
  }
  const worstTransition = transitions.length ? Math.max(...transitions.map(t => t.width)) : 0;
  const checks = [
    { name: 'passbandRipple', spec: rippleSpec, measured: measuredRipple, pass: measuredRipple <= rippleSpec + 1e-9 },
    { name: 'stopbandAttenuation', spec: attenSpec, measured: sbUnverifiable ? Infinity : -sbMax, pass: !sbUnverifiable && sbMax <= -attenSpec + 1e-9 },
    { name: 'transitionWidth', spec: widthSpec, measured: worstTransition, pass: worstTransition <= widthSpec + 1e-9 }
  ];
  if (Number.isFinite(spec.symmetryErrorMax)) {
    const sym = extras.symmetryError;
    checks.push({
      name: 'phaseSymmetry', spec: spec.symmetryErrorMax,
      measured: Number.isFinite(sym) ? sym : NaN,
      pass: Number.isFinite(sym) ? sym <= spec.symmetryErrorMax : false
    });
  }
  const pass = checks.every(c => c.pass);
  return {
    pass,
    sampled: true,
    bands: { passband, stopbands },
    checks,
    transitions,
    measured: {
      passbandRippleDb: measuredRipple,
      passbandMaxDb: pbMax,
      stopbandMaxDb: sbMax,
      worstTransitionWidth: worstTransition
    }
  };
}

/* -------------------------------------------------------------------------- */
/* SHA-256 fingerprinting (pure JS, no dependencies)                          */
/* -------------------------------------------------------------------------- */

function utf8Bytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00); i++; }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return Uint8Array.from(out);
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

/** SHA-256 of a string (UTF-8) or byte array, returned as lowercase hex. */
export function sha256Hex(input) {
  const bytes = typeof input === 'string' ? utf8Bytes(input) : Uint8Array.from(input);
  const bitLen = bytes.length * 8;
  const padded = Math.ceil((bytes.length + 9) / 64) * 64;
  const msg = new Uint8Array(padded);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(padded - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded - 4, bitLen >>> 0, false);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Int32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < padded; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(block + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + hh) | 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Deterministic JSON: object keys sorted recursively, no whitespace.
 * Throws on non-finite numbers so a fingerprint never silently covers NaN.
 */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('canonicalJson cannot encode non-finite numbers');
    return JSON.stringify(value);
  }
  if (ArrayBuffer.isView(value)) value = Array.from(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  throw new RangeError('canonicalJson cannot encode ' + typeof value);
}

/* -------------------------------------------------------------------------- */
/* Embedded and notebook exporters                                            */
/* -------------------------------------------------------------------------- */

function safeIdent(name) {
  let s = String(name).replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(s)) s = '_' + s;
  return s;
}

function floatList(values) {
  return values.map(v => Number(v).toPrecision(12)).join(', ');
}

// Signed Q2.30 spans [-2, 2): the most negative raw value is -2^31.
function q30(value) {
  return Math.round(clamp(value, -2, 2 - Math.pow(2, -30)) * (1 << 30));
}

/**
 * Embedded-ready C/C++ header with both float and fixed-point (Q2.30)
 * coefficient arrays. Covers the biquad and, optionally, the FIR design.
 */
export function exportEmbeddedHeader(options = {}) {
  const name = safeIdent(options.name ?? 'filter');
  const upper = name.toUpperCase();
  const guard = `${upper}_COEFFS_H`;
  const iir = options.iir;
  if (iir) for (const k of ['b0', 'b1', 'b2', 'a1', 'a2']) {
    if (!isFiniteNumber(iir[k])) throw new RangeError(`coefficient ${k} is not finite`);
  }
  const fir = options.fir;
  if (fir) for (let i = 0; i < fir.length; i++) {
    if (!Number.isFinite(fir[i])) throw new RangeError(`fir tap ${i} is not finite`);
  }
  const L = [];
  L.push('/* Auto-generated by FFT Filter Bench. Zero dependencies. */');
  L.push('/* IIR is Direct Form II Transposed with a0 normalized to 1. */');
  L.push('/* Fixed-point arrays are signed Q2.30: raw / 2^30 = real value. */');
  L.push(`#ifndef ${guard}`, `#define ${guard}`, '', '#include <stdint.h>', '');
  if (iir) {
    L.push(`#define ${upper}_IIR_B0 ${iir.b0.toPrecision(12)}`);
    L.push(`#define ${upper}_IIR_B1 ${iir.b1.toPrecision(12)}`);
    L.push(`#define ${upper}_IIR_B2 ${iir.b2.toPrecision(12)}`);
    L.push(`#define ${upper}_IIR_A1 ${iir.a1.toPrecision(12)}`);
    L.push(`#define ${upper}_IIR_A2 ${iir.a2.toPrecision(12)}`, '');
    L.push(`static const float ${name}_b[3] = { ${floatList([iir.b0, iir.b1, iir.b2])} };`);
    L.push(`static const float ${name}_a[3] = { 1.0, ${floatList([iir.a1, iir.a2])} };`);
    L.push(`static const int32_t ${name}_b_q30[3] = { ${[iir.b0, iir.b1, iir.b2].map(q30).join(', ')} };`);
    L.push(`static const int32_t ${name}_a_q30[3] = { ${(1 << 30)}, ${[iir.a1, iir.a2].map(q30).join(', ')} };`, '');
    L.push(`static inline float ${name}_process(float x, float *w1, float *w2) {`);
    L.push(`    float y = ${upper}_IIR_B0 * x + *w1;`);
    L.push(`    *w1 = ${upper}_IIR_B1 * x - ${upper}_IIR_A1 * y + *w2;`);
    L.push(`    *w2 = ${upper}_IIR_B2 * x - ${upper}_IIR_A2 * y;`);
    L.push('    return y;', '}', '');
  }
  if (fir) {
    L.push(`#define ${upper}_FIR_TAPS ${fir.length}`);
    L.push(`static const float ${name}_fir_b[${fir.length}] = { ${floatList(fir)} };`);
    L.push(`static const int32_t ${name}_fir_b_q30[${fir.length}] = { ${Array.from(fir, q30).join(', ')} };`, '');
  }
  L.push(`#endif /* ${guard} */`, '');
  return L.join('\n');
}

/** Python/SciPy snippet that rebuilds the designed filters with numpy+scipy. */
export function exportPythonSnippet(options = {}) {
  const name = safeIdent(options.name ?? 'filter');
  const iir = options.iir;
  if (iir) for (const k of ['b0', 'b1', 'b2', 'a1', 'a2']) {
    if (!isFiniteNumber(iir[k])) throw new RangeError(`coefficient ${k} is not finite`);
  }
  const fir = options.fir;
  if (fir) for (let i = 0; i < fir.length; i++) {
    if (!Number.isFinite(fir[i])) throw new RangeError(`fir tap ${i} is not finite`);
  }
  const fs = isFiniteNumber(options.sampleRate) ? options.sampleRate : 48000;
  const L = [];
  L.push('# Auto-generated by FFT Filter Bench. Requires numpy and scipy.');
  L.push('import numpy as np');
  L.push('from scipy import signal');
  L.push('');
  L.push(`SAMPLE_RATE = float(${fs})`);
  if (iir) {
    L.push(`${name}_b = np.array([${floatList([iir.b0, iir.b1, iir.b2])}])`);
    L.push(`${name}_a = np.array([1.0, ${floatList([iir.a1, iir.a2])}])`);
    L.push(`w, ${name}_h = signal.freqz(${name}_b, ${name}_a, worN=512)`);
    L.push(`# y = signal.lfilter(${name}_b, ${name}_a, x)`);
  }
  if (fir) {
    L.push(`${name}_fir = np.array([${floatList(fir)}])`);
    L.push(`wf, ${name}_fir_h = signal.freqz(${name}_fir, [1.0], worN=512)`);
    L.push(`# y_fir = signal.lfilter(${name}_fir, [1.0], x)`);
  }
  L.push('');
  return L.join('\n');
}

// Canonical report object shared by the JSON and CSV exporters, so both
// fingerprint the same content.
function designReportData(payload = {}) {
  return {
    config: payload.config ?? {},
    iir: payload.iir ?? null,
    fir: payload.fir ?? null,
    stability: payload.stability ?? null,
    specCheck: payload.specCheck ?? null,
    metrics: payload.metrics ?? {}
  };
}

/**
 * SHA-256 fingerprinted design report. The fingerprint covers the canonical
 * JSON of `report`, so two identical designs always fingerprint identically.
 */
export function exportDesignReport(payload = {}) {
  const report = designReportData(payload);
  const fingerprint = sha256Hex(canonicalJson(report));
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    generator: 'fft-filter-bench',
    fingerprintAlgorithm: 'SHA-256',
    fingerprint,
    report
  }, null, 2);
}

/** Flat CSV design summary carrying the same SHA-256 fingerprint. */
export function exportDesignReportCSV(payload = {}) {
  const report = designReportData(payload);
  const fingerprint = sha256Hex(canonicalJson(report));
  const rows = [['field', 'value']];
  rows.push(['generator', 'fft-filter-bench']);
  rows.push(['schema_version', String(SCHEMA_VERSION)]);
  rows.push(['fingerprint_sha256', fingerprint]);
  const cfg = report.config || {};
  for (const key of Object.keys(cfg).sort()) rows.push(['config_' + key, String(cfg[key])]);
  if (report.iir) {
    for (const key of ['b0', 'b1', 'b2', 'a1', 'a2']) rows.push(['iir_' + key, String(report.iir[key])]);
  }
  if (report.fir && report.fir.taps != null) rows.push(['fir_taps', String(report.fir.taps)]);
  if (report.stability) {
    rows.push(['stable', String(report.stability.stable)]);
    if (report.stability.maxPoleRadius != null) rows.push(['max_pole_radius', String(report.stability.maxPoleRadius)]);
  }
  if (report.specCheck) {
    if (report.specCheck.fir) rows.push(['spec_fir_pass', String(report.specCheck.fir.pass)]);
    if (report.specCheck.iir) rows.push(['spec_iir_pass', String(report.specCheck.iir.pass)]);
  }
  return rows.map(r => r.map(csvField).join(',')).join('\n') + '\n';
}

/* -------------------------------------------------------------------------- */
/* URL-hash bookmark codec                                                    */
/* -------------------------------------------------------------------------- */

// Ordered key table: [hashKey, configKey, kind]. kinds: num, int, str, enum.
const HASH_SCHEMA = [
  ['p', 'preset', 'str'], ['fam', 'family', 'str'], ['fc', 'fc', 'num'],
  ['rp', 'rippleDb', 'num'], ['q', 'Q', 'num'], ['sr', 'sampleRate', 'int'],
  ['n', 'fftSize', 'int'], ['t1', 'tone1Hz', 'num'], ['t2', 'tone2Hz', 'num'],
  ['nz', 'noise', 'num'], ['sd', 'seed', 'int'], ['ft', 'firTaps', 'int'],
  ['wn', 'window', 'str'], ['sw', 'spectrumWindow', 'str'], ['pm', 'plotMode', 'str'],
  ['bv', 'bodeView', 'str'], ['fv', 'firView', 'str'],
  ['e1', 'specEdge1Hz', 'num'], ['e2', 'specEdge2Hz', 'num'],
  ['srp', 'specRippleDb', 'num'], ['sat', 'specAttenDb', 'num'],
  ['ssy', 'specSymmetryErr', 'num']
];

// Bookmarked values must stay inside the real control surface. Otherwise a
// shared URL can select modes the UI does not offer or force very large FFTs.
const HASH_ENUMS = {
  family: new Set(FILTER_FAMILIES),
  sampleRate: new Set([16000, 44100, 48000]),
  fftSize: new Set([512, 1024, 2048, 4096]),
  window: new Set(WINDOW_NAMES),
  spectrumWindow: new Set(WINDOW_NAMES),
  plotMode: new Set(['both', 'output']),
  bodeView: new Set(['mag', 'phase', 'phaseUnwrapped', 'grpDelay']),
  firView: new Set(['mag', 'phaseUnwrapped', 'grpDelay'])
};
const HASH_RANGES = {
  fc: [0.01, 0.49], rippleDb: [0.1, 6], Q: [0.5, 12],
  tone1Hz: [100, 8000], tone2Hz: [1000, 22000], noise: [0, 0.6],
  seed: [0, 4294967295], firTaps: [9, 129],
  specEdge1Hz: [0, 24000], specEdge2Hz: [0, 24000],
  specRippleDb: [0.01, 12], specAttenDb: [1, 140], specSymmetryErr: [0, 1]
};

function canonicalHashValue(configKey, kind, value) {
  let v = value;
  if (kind !== 'str') {
    const num = Number(value);
    if (!Number.isFinite(num)) return undefined;
    v = kind === 'int' ? Math.trunc(num) : num;
  }
  const allowed = HASH_ENUMS[configKey];
  if (allowed && !allowed.has(v)) return undefined;
  const range = HASH_RANGES[configKey];
  if (range && (v < range[0] || v > range[1])) return undefined;
  return v;
}

export const CONFIG_HASH_VERSION = '2';

/** Serialize a config object into a compact bookmark hash string (no '#'). */
export function serializeConfigHash(config = {}) {
  const parts = ['v=' + CONFIG_HASH_VERSION];
  for (const [hk, ck, kind] of HASH_SCHEMA) {
    const v = config[ck];
    if (v === undefined || v === null) continue;
    const cleaned = kind === 'str' ? String(v).replace(/[^A-Za-z0-9_.-]/g, '') : v;
    const canonical = canonicalHashValue(ck, kind, cleaned);
    if (canonical === undefined) continue;
    const enc = String(canonical);
    if (enc === '') continue;
    parts.push(hk + '=' + enc);
  }
  return parts.join('&');
}

/**
 * Parse a bookmark hash string ('#' optional) into a plain config object.
 * Returns null when the string carries no recognizable version marker or no
 * valid fields, so a page shared without a meaningful hash starts from
 * defaults instead of corrupt state. Unknown keys are ignored; invalid values
 * are dropped field by field.
 */
export function parseConfigHash(text) {
  const raw = String(text ?? '').replace(/^#/, '');
  if (!raw) return null;
  const pairs = Object.create(null);
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    pairs[part.slice(0, eq)] = part.slice(eq + 1);
  }
  if (pairs.v !== CONFIG_HASH_VERSION) return null;
  const config = {};
  let validFields = 0;
  for (const [hk, ck, kind] of HASH_SCHEMA) {
    if (!(hk in pairs)) continue;
    const v = pairs[hk];
    if (kind === 'str' && !/^[A-Za-z0-9_.-]+$/.test(v)) continue;
    const canonical = canonicalHashValue(ck, kind, v);
    if (canonical !== undefined) {
      config[ck] = canonical;
      validFields++;
    }
  }
  return validFields ? config : null;
}

/* -------------------------------------------------------------------------- */
/* In-page self-test battery                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Engine self-verification: FFT/IFFT round trip, Parseval's theorem,
 * Butterworth -3.01 dB at cutoff, FIR unity DC gain and constant group
 * delay, BIBO pole stability for every design family, polynomial roots,
 * SHA-256 known vectors and the spec-mask verifier itself.
 */
export function runSelfTests() {
  const results = [];
  const check = (name, pass, detail = '') => results.push({ name, pass: !!pass, detail: String(detail) });
  try {
    // 1. FFT / IFFT round trip error.
    const N = 256, rand = (() => { let s = 0x1234567; return () => { s = (s + 0x6D2B79F5) >>> 0; return s / 4294967296; }; })();
    const xr = new Float64Array(N), xi = new Float64Array(N);
    for (let i = 0; i < N; i++) xr[i] = rand() * 2 - 1;
    const r0 = xr.slice(), i0 = xi.slice();
    fft(xr, xi, false); fft(xr, xi, true);
    let maxErr = 0;
    for (let i = 0; i < N; i++) maxErr = Math.max(maxErr, Math.abs(xr[i] - r0[i]), Math.abs(xi[i] - i0[i]));
    check('FFT/IFFT round trip < 1e-10', maxErr < 1e-10, `max error ${maxErr.toExponential(2)}`);
    // 2. Parseval energy.
    const { real, imag } = fftReal(r0);
    const p = parsevalEnergy(r0, null, real, imag);
    const rel = Math.abs(p.timeEnergy - p.freqEnergy) / Math.max(p.timeEnergy, 1e-12);
    check("Parseval's theorem holds", rel < 1e-12, `relative error ${rel.toExponential(2)}`);
    // 3. Butterworth cutoff gain.
    let worst = 0;
    for (const fc of [0.02, 0.08, 0.15, 0.3, 0.45]) {
      const c = butterworthLowpass(fc);
      const magDb = linearToDb(biquadFrequencyResponse(c, TAU * fc).magnitude);
      worst = Math.max(worst, Math.abs(magDb + 3.0103));
    }
    check('Butterworth -3.0103 dB at cutoff', worst < 0.02, `worst deviation ${worst.toFixed(4)} dB`);
    // 4. FIR unity DC gain, symmetry and constant group delay.
    const fir = designFirLowpass({ taps: 33, fc: 0.1, window: 'hamming' });
    const dc = firFrequencyResponseEx(fir.coefficients, 0);
    const gd = Math.abs(firFrequencyResponseEx(fir.coefficients, 0.37).groupDelay - 16);
    const sym = firSymmetryError(fir.coefficients);
    check('FIR unity DC gain', Math.abs(dc.magnitude - 1) < 1e-9, `DC gain ${dc.magnitude.toFixed(9)}`);
    check('FIR linear-phase symmetry', sym < 1e-12, `symmetry error ${sym.toExponential(2)}`);
    check('FIR constant group delay (taps-1)/2', gd < 1e-6, `group delay error ${gd.toExponential(2)}`);
    // 5. BIBO stability of every design family.
    let allStable = true, anyFinite = true;
    for (const family of FILTER_FAMILIES) {
      const c = designFilter({ family, fc: 0.15, rippleDb: 1, Q: 2 });
      const st = biquadStability(c);
      allStable = allStable && st.stable;
      anyFinite = anyFinite && Number.isFinite(st.maxPoleRadius);
    }
    check('BIBO pole stability, all families', allStable && anyFinite, 'max |p_i| < 1 for butterworth, chebyshev, highpass, bandpass');
    // 6. Known unstable denominator rejected.
    const unstable = biquadStability({ b0: 1, b1: 0, b2: 0, a1: -2, a2: 1 });
    check('Unstable poles detected', !unstable.stable && unstable.maxPoleRadius >= 1, `max pole radius ${unstable.maxPoleRadius.toFixed(4)}`);
    // 7. Polynomial roots on a constructed quartic with roots at
    // +/-0.5 and +/-i: (z^2 - 0.25)(z^2 + 1) = z^4 + 0.75 z^2 - 0.25.
    const pr = polyRoots([1, 0, 0.75, 0, -0.25]);
    const radii = pr.roots.map(r => Math.hypot(r.real, r.imag)).sort((x, y) => x - y);
    const rootsOk = pr.converged && pr.roots.length === 4 &&
      Math.abs(radii[0] - 0.5) < 1e-6 && Math.abs(radii[1] - 0.5) < 1e-6 &&
      Math.abs(radii[2] - 1) < 1e-6 && Math.abs(radii[3] - 1) < 1e-6;
    check('Laguerre polynomial roots', rootsOk, `residual ${pr.maxResidual.toExponential(2)}`);
    // 8. SHA-256 known vectors.
    const hAbc = sha256Hex('abc');
    check('SHA-256 known vector', hAbc === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', hAbc.slice(0, 16) + '...');
    // 9. Spec-mask verifier sanity on a brick-wall-like sweep.
    const freq = new Float64Array(101), mag = new Float64Array(101);
    for (let i = 0; i <= 100; i++) { freq[i] = i / 100; mag[i] = freq[i] <= 0.2 ? -0.5 : -80; }
    const sc = specMaskCheck({ freq, mag }, { passband: [0, 0.2], stopbands: [[0.4, 1]], rippleDb: 1, attenDb: 40, transitionWidth: 0.25 });
    check('Spec-mask verifier PASS case', sc.pass, `ripple ${sc.measured.passbandRippleDb.toFixed(2)} dB, atten ${sc.measured.stopbandMaxDb.toFixed(1)} dB`);
    const scFail = specMaskCheck({ freq, mag }, { passband: [0, 0.2], stopbands: [[0.4, 1]], rippleDb: 0.25, attenDb: 90, transitionWidth: 0.05 });
    check('Spec-mask verifier FAIL case', !scFail.pass, 'tight spec correctly fails');
    // 10. Bode sweep stays finite even at transmission zeros.
    const bode = biquadBode(designBandpass(0.2, 2), 256);
    check('Bode sweep finite at zeros', bode.mag.every(Number.isFinite) && bode.grpDelay.every(Number.isFinite), '256-point sweep');
  } catch (err) {
    check('Self-test battery completed', false, 'threw: ' + err.message);
  }
  const pass = results.filter(r => r.pass).length;
  return { ok: pass === results.length, pass, total: results.length, results };
}

/** Minimal standalone HTML snapshot. The interactive app is index.html. */
export function generateWorkbenchHTML() {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>FFT Filter Bench Snapshot</title></head>
<body><h1>FFT Filter Bench</h1>
<p>Static SVG snapshot generated from src/dsp.mjs. Open index.html for the interactive workbench.</p>
<div id="poleZeroPlot"></div><div id="bodeMagPlot"></div><div id="bodePhasePlot"></div><div id="bodeGdPlot"></div>
<script type="module">
import { butterworthLowpass, chebyshevLowpass, biquadBode, poleZeroPlotData,
  exportCHeader, exportCSV, renderPoleZeroSVG, renderBodeMagSVG,
  renderBodePhaseSVG, renderBodeGroupDelaySVG } from './src/dsp.mjs';
const c = butterworthLowpass(0.2), b = biquadBode(c), p = poleZeroPlotData(c);
document.getElementById('poleZeroPlot').innerHTML = renderPoleZeroSVG(p);
document.getElementById('bodeMagPlot').innerHTML = renderBodeMagSVG(b);
document.getElementById('bodePhasePlot').innerHTML = renderBodePhaseSVG(b);
document.getElementById('bodeGdPlot').innerHTML = renderBodeGroupDelaySVG(b);
void chebyshevLowpass; void exportCHeader; void exportCSV;
</script></body></html>`;
}
