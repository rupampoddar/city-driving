import { Biquad } from "./engine-synth";

/**
 * Tyres sliding on tarmac.
 *
 * Rubber stretches, lets go and grabs again, over and over, and never twice the
 * same way. Too regular and it whistles like a toy; any hiss mixed in and it
 * sounds like a radio between stations. So there is no noise in here at all, only
 * uneven grabbing: a low, rubbery scrub rather than a squeal.
 *
 * Plain maths, like `engine-synth.ts`. `process` must not allocate.
 */

/** Grabs per second when a slide starts, and how many more in a full one. */
const RATE = 150;
const CLIMB = 70;
/** How far one grab strays from the next. Lower and it starts to whistle. */
const STRAY = 0.09;
/** Where the tyre's body rings: [Hz, sharpness, loudness]. */
const BODY = [
  [310, 1.1, 1],
  [560, 1.4, 0.75],
  [980, 1.8, 0.22],
] as const;
/** Takes the edge off each grab, in Hz. */
const SOFTEN = 1500;
const LEVEL = 0.3;

/** Each patch of rubber keeps its own time. */
const PATCHES = [1, 1.02, 0.67, 1.5] as const;
/** The share of each grab spent stretching; the rest is letting go. */
const STRETCH = 0.8;

export class TyreSynth {
  private readonly sampleRate: number;
  private readonly phase = [0, 0.3, 0.55, 0.8];
  private readonly wobble = [1, 1, 1, 1];
  private readonly bite = [1, 1, 1, 1];
  private readonly body: Biquad[];
  private readonly soften: Biquad;
  private swell = 0.8;
  private swellTo = 0.8;
  private slide = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.soften = new Biquad(sampleRate);
    this.soften.lowpass(SOFTEN, 0.7);
    this.body = BODY.map(([hz, sharpness]) => {
      const filter = new Biquad(sampleRate);
      filter.bandpass(hz, sharpness);
      return filter;
    });
  }

  /** Fills `out`. `slide` is how hard the tyres are sliding and `pace` how fast the car goes, both 0 to 1. */
  process(out: Float32Array, slide: number, pace: number): void {
    const { sampleRate, phase, wobble, bite, body } = this;
    if (slide < 0.001 && this.slide < 0.001) {
      out.fill(0);
      return;
    }
    const ease = 1 - Math.exp(-1 / ((slide > this.slide ? 0.07 : 0.12) * sampleRate));
    const swellEase = 1 - Math.exp(-1 / (0.025 * sampleRate));
    if (Math.random() < (out.length / sampleRate) * 18) this.swellTo = 0.55 + Math.random() * 0.45;

    for (let i = 0; i < out.length; i++) {
      this.slide += (slide - this.slide) * ease;
      this.swell += (this.swellTo - this.swell) * swellEase;
      const rate = (RATE + CLIMB * this.slide) * (0.7 + 0.3 * pace);

      let rubber = 0;
      for (let p = 0; p < PATCHES.length; p++) {
        phase[p] += (rate * PATCHES[p] * wobble[p]) / sampleRate;
        if (phase[p] >= 1) {
          phase[p] -= 1;
          wobble[p] = 1 + (Math.random() * 2 - 1) * STRAY;
          bite[p] = 0.6 + Math.random() * 0.4;
        }
        const t = phase[p];
        const letGo = t < STRETCH ? 0 : (t - STRETCH) / (1 - STRETCH);
        const pull = t < STRETCH ? t / STRETCH : 1 - letGo;
        rubber += (pull - 0.5) * bite[p];
      }

      let sum = 0;
      for (let b = 0; b < body.length; b++) sum += body[b].run(rubber) * BODY[b][2];
      out[i] = this.soften.run(Math.tanh(sum * 0.9)) * this.swell * this.slide * LEVEL;
    }
  }
}
