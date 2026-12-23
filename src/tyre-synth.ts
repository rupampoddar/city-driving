/**
 * Tyres sliding on tarmac.
 *
 * Rubber grips, stretches and lets go hundreds of times a second, so a squeal has
 * a pitch, but one that is never quite steady. Hiss through a filter has no pitch
 * at all and sounds like a radio between stations.
 *
 * Plain maths, like `engine-synth.ts`. `process` must not allocate.
 */

/** Two tyres are never in tune with each other. */
const PITCHES = [1, 1.17] as const;

export class TyreSynth {
  private readonly sampleRate: number;
  private readonly phase = [0, 0.4];
  /** Pitch and strength of the grip-and-slip now under way. */
  private readonly wobble = [1, 1];
  private readonly bite = [1, 1];
  /** Slower wandering of each tyre's pitch and loudness. */
  private readonly drift = [0, 0];
  private readonly swell = [0.8, 0.6];
  private readonly swellTo = [0.8, 0.6];
  private slide = 0;
  private low = 0;
  private lower = 0;
  private soft = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  /** Fills `out`. `slide` is how hard the tyres are sliding and `pace` how fast the car goes, both 0 to 1. */
  process(out: Float32Array, slide: number, pace: number): void {
    const { sampleRate, phase, wobble, bite, drift, swell, swellTo } = this;
    if (slide < 0.001 && this.slide < 0.001) {
      out.fill(0);
      return;
    }
    const ease = 1 - Math.exp(-1 / ((slide > this.slide ? 0.05 : 0.09) * sampleRate));
    const swellEase = 1 - Math.exp(-1 / (0.03 * sampleRate));
    const soften = 1 - Math.exp((-2 * Math.PI * 2400) / sampleRate);
    const deep = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);

    const blockSeconds = out.length / sampleRate;
    for (let t = 0; t < 2; t++) {
      drift[t] += (Math.random() - 0.5) * 0.02 - drift[t] * 0.03;
      if (Math.random() < blockSeconds * 14) swellTo[t] = 0.45 + Math.random() * 0.55;
    }

    for (let i = 0; i < out.length; i++) {
      this.slide += (slide - this.slide) * ease;
      const pitch = (470 + 260 * this.slide) * (0.72 + 0.28 * pace);

      let squeal = 0;
      for (let t = 0; t < 2; t++) {
        phase[t] += (pitch * PITCHES[t] * wobble[t] * (1 + drift[t])) / sampleRate;
        if (phase[t] >= 1) {
          phase[t] -= 1;
          wobble[t] = 1 + (Math.random() - 0.5) * 0.07;
          bite[t] = 0.75 + Math.random() * 0.5;
        }
        swell[t] += (swellTo[t] - swell[t]) * swellEase;
        const a = phase[t] * 2 * Math.PI;
        squeal += (Math.sin(a) + 0.42 * Math.sin(2 * a) + 0.2 * Math.sin(3 * a)) * bite[t] * swell[t];
      }
      this.soft += (squeal - this.soft) * soften;

      // The dull rumble of rubber dragging, far too low to hear as hiss.
      this.low += (Math.random() * 2 - 1 - this.low) * deep;
      this.lower += (this.low - this.lower) * deep;

      out[i] = this.slide * (this.soft * 0.16 * this.slide + this.lower * 1.3);
    }
  }
}
