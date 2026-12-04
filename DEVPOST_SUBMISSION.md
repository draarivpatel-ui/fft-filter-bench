# FFT Filter Bench

An offline digital signal processing workbench that runs in one browser page.
Design a biquad or FIR filter and see its waveform, spectrum, frequency
response, poles and zeros, delay and stability verdict change together, then
hear the signal before and after the filter.

**Live demo** <https://aariv.xyz/fft-filter-bench/>

## Inspiration

A filter is usually judged from one graph. Magnitude alone hides the delay,
the pole positions hide the stability margin, and a spectrum alone hides what
the output waveform and the sound actually become. We wanted one bench where
changing a cutoff updates every view at once, where the difference is audible
and not only visible, and where every number on screen can be exported and
checked.

## What it does

FFT Filter Bench takes a seeded synthetic stimulus, passes it through an IIR
biquad and an FIR windowed-sinc filter, and shows the whole experiment on one
page.

- The page opens with a one-paragraph problem statement, then a row of live
  status cards: stability, maximum pole radius, gain at cutoff, group delay at
  DC, input and output RMS, Parseval error and a finite-sample check.
- A listen bar sits directly under the status cards, inside the first screen
  at 1440x900 and 1366x768. **Play dry**, **Play filtered** and **Play FIR
  output** loop the same stimulus through nothing, through the designed biquad
  and through the designed FIR. The button of the variant that is sounding is
  marked as pressed. Level and mute are always within reach and the level is
  clamped to 0.8.
- Live plots: source and filtered waveforms, windowed FFT magnitude spectra,
  Bode magnitude, phase, unwrapped phase and group delay for the biquad, the
  FIR impulse response and frequency response, two z-planes (biquad poles and
  zeros, and FIR zeros), and a spec-mask verifier drawn over the measured
  response.
- Four synthetic presets: voice-band cleanup, an anti-alias study, two-tone
  isolation and wideband noise. Every preset is labelled synthetic. Nothing is
  measured from hardware, a microphone or a real channel.
- Controls for sample rate, FFT size, tone frequencies, noise, seed, filter
  family, cutoff, ripple, Q, FIR taps and window. Every change recomputes the
  whole experiment.
- Pointer and keyboard probes give exact values at any sample, bin, frequency
  or tap. Arrow keys move the probe, Enter pins it and Escape releases it.
- Eleven local exports: a schema-v2 JSON snapshot, coefficient CSV, Bode CSV,
  spectrum CSV, a biquad C header, an embedded coefficient header with
  floating-point and Q2.30 arrays, a Python/SciPy snippet, SHA-256
  fingerprinted JSON and CSV reports, and input and filtered WAV files.
- An in-page self-test battery of 13 checks, and bookmarks that keep the whole
  design in the URL.

In the default preset the stimulus is a 1 kHz tone with interference tones at
7 kHz and 15 kHz and seeded noise, and the filter is a Butterworth lowpass at
fc 0.08, which is 3840 Hz at the 48000 Hz sample rate. The status card reports
its gain at cutoff as -3.01 dB, and on the engine's 512-point sweep it
measures about -11.6 dB at 7 kHz and about -30.6 dB at 15 kHz. Pressing
**Play dry** and then **Play filtered** is the lowpass removing the
interference from the tone.

Everything is computed in the page. A Content Security Policy forbids network
connections, and the page loads no remote resource.

## How we built it

`src/dsp.mjs` is the single source of truth for the engine: an in-place
radix-2 decimation-in-time FFT, direct-form FIR convolution, direct-form II
transposed biquad filtering, windowed-sinc FIR design, RBJ-style Butterworth
lowpass and highpass sections, a constant-peak bandpass, a Chebyshev Type I
lowpass from analog prototype poles with a prewarped bilinear transform, a
certified polynomial root solver, the second-order Jury stability criterion,
an analytic complex frequency response, a spec-mask verifier and SHA-256.
`scripts/build-bundle.mjs` wraps the same source into `src/dsp.cjs`, so the
browser and the Node tests share one algorithm with nothing duplicated. The
browser bundle exposes 97 functions.

`app.js` is the controller: one state object, a recompute on every control
change, Canvas and SVG drawing, z-plane interaction, WebAudio playback,
probes, exports and bindings. `index.html` and `style.css` ship the page.
There is no build step to run, no package to install and no server.

## Challenges

- **The first designs did not pass their own tests.** The project's engineering
  write-up records that three of the original 37 tests failed: the Chebyshev
  lowpass had a DC gain that ranged from about 0.14 to 3.4 depending on cutoff,
  the Butterworth section reported +0.41 dB instead of about -3 dB at its
  stated cutoff, and the analytic group delay had the wrong sign. Fixing them
  meant choosing one frequency convention and holding it everywhere.
- **The thing a judge can feel was buried.** The listen controls used to sit
  below all nine plot panels. They now sit in the first screen, and the page
  marks which variant is sounding.
- **A label disagreed with the engine.** The preset note and the README called
  the second interference tone 17 kHz. The page builds that tone 8 kHz above
  the second slider tone, which is 15 kHz in the default preset. The note, the
  README and a test now agree with the engine.
- **Saying what is not established.** The engine has not been compared against
  a reference filter-design library, so its numbers are checked against
  mathematical identities and its own tests, not against another tool.

## Accomplishments

- 376 Node tests pass with 0 failures.
- A one-click **Run 30s Judge Demo** replays three experiments on the live engine and ends on a verdict the workbench's own spec badge repeats. With the mask tightened to 60 dB, one of four designs passes, and the card says so.
- The in-page battery passes 13 of 13 checks in the browser, among them an
  FFT/IFFT round trip, Parseval's theorem, Butterworth at -3.0103 dB at cutoff,
  FIR unity DC gain and linear phase, pole stability for every filter family,
  polynomial root solving, the SHA-256 known vector and both verdicts of the
  spec-mask verifier.
- At load the default experiment reports a stable filter with a maximum pole
  radius of 0.70129, -3.01 dB at cutoff, a DC group delay of 2.754 samples and
  a Parseval relative error of 2.81e-15.
- Zero dependencies, zero external requests, zero console errors and zero
  horizontal overflow in headless Chrome at 1440x900, 1366x768 and 390x844.
- All five listen controls answer real pointer clicks at all three sizes, and
  the pressed mark follows the variant that is playing.

## What we learned

- A result a judge can hear is worth more than a tenth graph. Moving one panel
  changed what the first screen says about the tool.
- A test that compares the documentation with the code keeps them honest. One
  now ties the preset note to the tone the engine really builds.
- A number is only as good as its convention. Stating the frequency convention
  once, in one place, removed a whole class of sign and scale errors.

## What's next

- A comparison against a reference filter-design library, with the maximum
  deviation published.
- A level meter and a live spectrogram during playback.
- Equiripple and least-squares FIR design, and higher-order cascaded biquads.
- Gallery screenshots and a captioned demo video.

## Verification

Reproduced on December 4, 2026 on Node v26.8.1 and in headless Chrome.

| Check | Result | How |
| --- | --- | --- |
| Node test suite | 376 pass, 0 fail, 0 skipped | `npm test` |
| In-page self-test battery | 13 of 13 pass | **Run self-tests** in the workbench |
| Functions in the browser engine bundle | 97 | `src/dsp.cjs` |
| Local exports exercised by the controller tests | 11 | `ui.test.cjs`, `ui2.test.cjs` |
| Judge button and listen bar at 1440x900 and 1366x768 | button 100 to 138 px, listen bar 432 to 525 px, both in the first screen | Headless Chrome |
| Judge button and listen bar at 390x844 | button 418 to 456 px, listen bar 585 to 836 px of an 844 px screen | Headless Chrome |
| Listen controls through real pointer clicks | 5 of 5 answer correctly at each of 3 sizes | Headless Chrome |
| Judge demo playback | 3 experiments and the summary at 1440x900, control handed back at 390x844, card verdict equal to the live spec badge | Headless Chrome |
| Console errors, external requests, horizontal overflow | 0, 0 and 0 px at 1440x900, 1366x768 and 390x844 | Headless Chrome |

The Node suite uses a deterministic DOM and Canvas adapter for the page, not a
real browser. The browser rows were measured with a dependency-free script.

The repository also ships a Playwright audit, `npm run audit`, with 67 checks.
It was not run for this revision, because the Chromium build it needs was not
installed on the machine that made the December 4, 2026 change.

With the default target specification the biquad fails the sampled mask and
the badge reads `SAMPLED SPEC FAIL`. The self-tests cover both a PASS and a
FAIL case of the verifier.

## Limits we state up front

- Every stimulus is synthetic and generated locally. Nothing is measured from
  hardware or a real channel.
- The engine is double precision and offline. It does not model coefficient
  sensitivity, finite word length effects inside the filters, real converter
  noise or loudspeaker and room behaviour.
- The Q2.30 export quantizes coefficients but does not simulate the quantized
  response. A 16-bit WAV export demonstrates clipping and is not a perceptual
  audio test.
- The audition resynthesizes the stimulus at the device output rate, not at
  the configured sample rate.
- Agreement with a reference filter-design library is not established.

## Judge demo

1. Open <https://aariv.xyz/fft-filter-bench/>. The first screen shows the
   problem statement, the judge demo button and proof card, the status cards
   with **STABLE**, and the listen bar.
2. Press **Run 30s Judge Demo** and wait thirty seconds. The card reports the
   gain at each tone, the same FIR under three windows, and a 60 dB mask, and
   its last verdict matches the spec badge in the controls.
3. Press **Play dry**, then **Play filtered**. The status line under the bar
   reads `Playing dry` and then `Playing iir`, and the pressed mark moves to
   the button that is sounding. Press **Stop**.
4. Drag **Cutoff fc**. The waveform, the spectrum, the Bode response and the
   pole markers move together.
5. Switch the Bode view to **Group delay** and probe with the arrow keys.
   Enter pins the probe and Escape releases it.
6. Choose **Synthetic preset: wideband noise** to see Chebyshev passband
   ripple, then **Synthetic preset: two-tone isolation** for the bandpass.
7. Press **JSON snapshot** and **WAV: filtered** to take the exact experiment
   away.

## Links

- Live demo, <https://aariv.xyz/fft-filter-bench/>.
- Source and test suite, see the `README.md` in this repository.
- Engineering write-up of the filter corrections, `DEVPOST_UPGRADE.md`.
- License, MIT, see `LICENSE`.
- Security policy, see `SECURITY.md`.
