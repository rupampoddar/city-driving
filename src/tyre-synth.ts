import { Biquad } from "./engine-synth";

/**
 * Tyres sliding on tarmac.
 *
 * Rubber stretches, lets go and grabs again, over and over, and never twice the
 * same way. Too regular and it whistles like a toy; no pattern at all and it
 * hisses like a radio between stations. This sits in between: four patches of
 * rubber, each with its own unsteady rhythm, heard through the tyre's hollow body.
 *
 * Plain maths, like `engine-synth.ts`. `process` must not allocate.
 */

/** Grabs per second when a slide starts, and how many more in a full one. */
const RATE = 290;
const CLIMB = 170;
/** How far one grab strays from the next. Lower and it starts to whistle. */
const STRAY = 0.2;
/** Grit thrown up as the rubber lets go. Higher and it starts to hiss. */
const GRIT = 1.5;
/** Where the tyre's body rings: [Hz, sharpness, loudness]. */
const BODY = [
  [620, 1.2, 1],
  [1150, 1.6, 0.8],
  [1900, 1.8, 0.3],
] as const;
const LEVEL = 0.46;

/** Each patch of rubber keeps its own time. */
const PATCHES = [1, 1.14, 0.87, 1.33] as const;
/** The share of each grab spent stretching; the rest is letting go. */
const STRETCH = 0.8;

export class TyreSynth {
  private readonly sampleRate: number;
  private readonly phase = [0, 0.3, 0.55, 0.8];
  private readonly wobble = [1, 1, 1, 1];
  private readonly bite = [1, 1, 1, 1];
  private readonly body: Biquad[];
  private swell = 0.8;
  private swellTo = 0.8;
  private slide = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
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
      const hiss = Math.random() * 2 - 1;

      let rubber = 0;
      for (let p = 0; p < PATCHES.length; p++) {
        phase[p] += (rate * PATCHES[p] * wobble[p]) / sampleRate;
        if (phase[p] >= 1) {
          phase[p] -= 1;
          wobble[p] = 1 + (Math.random() * 2 - 1) * STRAY;
          bite[p] = 0.35 + Math.random() * 0.65;
        }
        const t = phase[p];
        const letGo = t < STRETCH ? 0 : (t - STRETCH) / (1 - STRETCH);
        const pull = t < STRETCH ? t / STRETCH : 1 - letGo;
        rubber += (pull - 0.5 + hiss * GRIT * letGo * (1 - letGo) * 2) * bite[p];
      }

      let sum = 0;
      for (let b = 0; b < body.length; b++) sum += body[b].run(rubber) * BODY[b][2];
      out[i] = Math.tanh(sum * 0.9) * this.swell * this.slide * LEVEL;
    }
  }
}
