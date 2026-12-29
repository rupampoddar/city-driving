/**
 * The engine sound, worked out one sample at a time.
 *
 * Each cylinder lets out a puff of exhaust once per cycle. The puffs differ a
 * little every time, ring in the exhaust pipe, and pass through a silencer. That
 * is where an engine's character comes from: steady waves at the same pitch only
 * ever sound like a synthesiser.
 *
 * Plain maths with no Web Audio in it, so it can run in an audio worklet and be
 * rendered to a file by a script. `process` must not allocate.
 */

export interface EngineVoice {
  /** What the engine sounds like it is turning at, at the bottom and top of the
   *  gauge. The physics revs every car over the same range; a bus must not. */
  idle: number;
  redline: number;
  /** When each cylinder fires, as a fraction of the cycle, and which exhaust pipe
   *  it feeds. Even gaps hum; uneven gaps per pipe burble. */
  firing: readonly (readonly [at: number, pipe: 0 | 1])[];
  /** Seconds a puff takes. Longer is softer and duller. */
  puff: number;
  /** Seconds for sound to go down each pipe and back, and how much returns. */
  pipes: readonly [number, number];
  ring: number;
  /** Where the silencer starts to cut, in Hz. Lower is quieter and deeper. */
  silencer: number;
  /** Below this many Hz the tail pipe stops carrying. */
  openAir: number;
  /** A broad bump that gives the car its body: [Hz, dB]. */
  body: readonly [number, number];
  /** Breath of the air intake under load, and its pitch in Hz. */
  intake: number;
  intakeHz: number;
  /** Diesel knock. */
  knock: number;
  /** How much one puff differs from the next, 0 to 1. */
  uneven: number;
  /** Pops from the exhaust after lifting off, 0 to 1. */
  pops: number;
  /** How hard the sound is pushed before it rounds off, then how loud it plays. */
  gain: number;
  level: number;
  /** Lets out a hiss of air when it pulls up. */
  airBrakes: boolean;
  /** Pitch of the horn; 1 is an ordinary car. */
  horn: number;
}

/** The revs the physics reports, which every voice is mapped from. */
const GAUGE_IDLE = 900;
const GAUGE_REDLINE = 7200;

const MAX_CYLINDERS = 12;

/** Second-order filter; coefficients follow the RBJ cookbook. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;
  private readonly sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  private set(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): void {
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  lowpass(hz: number, q: number): void {
    const w = (2 * Math.PI * Math.min(hz, this.sampleRate * 0.45)) / this.sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    this.set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  highpass(hz: number, q: number): void {
    const w = (2 * Math.PI * hz) / this.sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    this.set((1 + c) / 2, -1 - c, (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  bandpass(hz: number, q: number): void {
    const w = (2 * Math.PI * hz) / this.sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    this.set(alpha, 0, -alpha, 1 + alpha, -2 * Math.cos(w), 1 - alpha);
  }

  peak(hz: number, q: number, db: number): void {
    const w = (2 * Math.PI * hz) / this.sampleRate;
    const a = 10 ** (db / 40);
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    this.set(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a);
  }

  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** An exhaust pipe: sound bounces off the open end and comes back upside down. */
class Pipe {
  private readonly line: Float32Array;
  private at = 0;
  private damp = 0;
  private readonly dull: number;
  delay = 1;

  constructor(sampleRate: number) {
    this.line = new Float32Array(Math.ceil(sampleRate * 0.05));
    this.dull = 1 - Math.exp((-2 * Math.PI * 2700) / sampleRate);
  }

  run(x: number, ring: number): number {
    const { line } = this;
    let from = this.at - this.delay;
    if (from < 0) from += line.length;
    const whole = Math.floor(from);
    const f = from - whole;
    const i = whole % line.length;
    const back = line[i] * (1 - f) + line[(i + 1) % line.length] * f;
    // Each trip loses its top end.
    this.damp += (back - this.damp) * this.dull;
    const y = x - this.damp * ring;
    line[this.at] = y;
    this.at = this.at + 1 === line.length ? 0 : this.at + 1;
    return y;
  }
}

export class EngineSynth {
  private voice!: EngineVoice;
  /** Waiting for the old engine to fade before it takes over. */
  private next: EngineVoice | null = null;
  private fade = 0;
  private rpm = GAUGE_IDLE;
  private load = 0;
  private cycle = 0;
  private drift = 0;
  /** The load a moment ago, to tell a lift-off from plain coasting. */
  private lately = 0;
  private knock = 0;
  private pop = 0;
  private slow = 0;
  private readonly strength = new Float32Array(MAX_CYLINDERS).fill(1);
  private readonly since = new Float32Array(MAX_CYLINDERS).fill(1);
  private readonly pipes: [Pipe, Pipe];
  private readonly silencer: Biquad;
  private readonly silencer2: Biquad;
  private readonly body: Biquad;
  private readonly rumble: Biquad;
  private readonly intake: Biquad;
  private readonly rattle: Biquad;
  private readonly sampleRate: number;

  constructor(sampleRate: number, voice: EngineVoice) {
    this.sampleRate = sampleRate;
    this.pipes = [new Pipe(sampleRate), new Pipe(sampleRate)];
    this.silencer = new Biquad(sampleRate);
    this.silencer2 = new Biquad(sampleRate);
    this.body = new Biquad(sampleRate);
    this.rumble = new Biquad(sampleRate);
    this.intake = new Biquad(sampleRate);
    this.rattle = new Biquad(sampleRate);
    this.fit(voice);
  }

  /** Swaps engines behind a very short dip, so there is no click. */
  setVoice(voice: EngineVoice): void {
    this.next = voice;
  }

  private fit(voice: EngineVoice): void {
    this.voice = voice;
    this.pipes[0].delay = voice.pipes[0] * this.sampleRate;
    this.pipes[1].delay = voice.pipes[1] * this.sampleRate;
    this.body.peak(voice.body[0], 0.8, voice.body[1]);
    this.rumble.highpass(32, 0.7);
    this.intake.bandpass(voice.intakeHz, 0.9);
    this.rattle.bandpass(950, 2.5);
  }

  /** Fills `out`. `gauge` is the physics' revs, `load` how hard the engine works, 0 to 1. */
  process(out: Float32Array, gauge: number, load: number): void {
    if (this.next && this.fade < 0.004) {
      this.fit(this.next);
      this.next = null;
    }
    const { voice, sampleRate, strength, since } = this;
    const { firing } = voice;
    const cylinders = firing.length;
    const revs = Math.min(1, Math.max(0, (gauge - GAUGE_IDLE) / (GAUGE_REDLINE - GAUGE_IDLE)));
    const target = voice.idle + revs * (voice.redline - voice.idle);

    // A little slack, so revs swing between gears instead of jumping.
    const rpmEase = 1 - Math.exp(-1 / (0.035 * sampleRate));
    const loadEase = 1 - Math.exp(-1 / ((load > this.load ? 0.045 : 0.09) * sampleRate));
    const latelyEase = 1 - Math.exp(-1 / (0.5 * sampleRate));
    const fadeTo = this.next ? 0 : 1;
    const fadeEase = 1 - Math.exp(-1 / (0.006 * sampleRate));
    const knockFade = Math.exp(-1 / (0.0022 * sampleRate));
    const popFade = Math.exp(-1 / (0.006 * sampleRate));
    const openAir = 1 - Math.exp((-2 * Math.PI * voice.openAir) / sampleRate);
    // Idling is lumpy; high revs even out.
    const uneven = voice.uneven * (1 - 0.65 * revs);
    this.drift += (Math.random() - 0.5) * 0.004 - this.drift * 0.02;

    const cut = voice.silencer * (0.6 + 0.55 * this.load + 0.45 * revs);
    this.silencer.lowpass(cut, 0.6);
    this.silencer2.lowpass(cut * 1.7, 0.6);

    // Each puff takes a fixed time plus a share of the cycle.
    // Air noise belongs to a slow, labouring engine. At high revs it turns to static.
    const rasp = 0.2 - 0.15 * revs;
    const perSecond = target / 120;
    const width = Math.min(0.5, 0.045 + voice.puff * perSecond);
    // Puffs come further apart at idle, so each has to count for more.
    const loudness = voice.level * (1.25 - 0.4 * revs);

    for (let i = 0; i < out.length; i++) {
      this.rpm += (target - this.rpm) * rpmEase;
      this.load += (load - this.load) * loadEase;
      this.lately += (this.load - this.lately) * latelyEase;
      const step = (this.rpm * (1 + this.drift)) / 120 / sampleRate;
      this.cycle += step;
      if (this.cycle >= 1) this.cycle -= 1;

      const hiss = Math.random() * 2 - 1;
      const push = 0.42 + 0.58 * this.load;
      let left = 0;
      let right = 0;
      for (let c = 0; c < cylinders; c++) {
        let t = this.cycle - firing[c][0];
        if (t < 0) t += 1;
        if (t < since[c]) {
          strength[c] = 1 + (Math.random() * 2 - 1) * uneven;
          this.knock = 1;
          const lifted = this.lately - this.load;
          if (lifted > 0.2 && revs > 0.3 && Math.random() < voice.pops * lifted * 0.5) {
            this.pop = 0.5 + Math.random() * 0.9;
          }
        }
        since[c] = t;
        if (t >= width) continue;
        const x = t / width;
        // Opens sharply, tails off gently, and rushes as it goes.
        const puff = 17.5 * x * (1 - x) ** 6 * strength[c] * push * (1 + hiss * rasp * this.load);
        if (firing[c][1] === 0) left += puff;
        else right += puff;
      }

      this.pop *= popFade;
      const bang = this.pop * (0.7 + 0.6 * hiss);
      const breath = this.intake.run(hiss * (0.25 + left + right)) * voice.intake * this.load * this.load * (0.35 - 0.23 * revs);
      this.knock *= knockFade;
      const rattle = voice.knock === 0 ? 0 : this.rattle.run(hiss * this.knock) * voice.knock * (0.6 + 0.4 * this.load);

      const pipes = this.pipes[0].run(left + bang, voice.ring) + this.pipes[1].run(right, voice.ring) * 0.85;
      const flow = this.silencer2.run(this.silencer.run(pipes));
      // What you hear outside is how fast the flow changes, so the deepest
      // notes fall away. Small speakers could not play them anyway.
      this.slow += (flow - this.slow) * openAir;
      const exhaust = (flow - this.slow) * 1.8;
      const sum = this.body.run(this.rumble.run(exhaust)) + breath + rattle;
      this.fade += (fadeTo - this.fade) * fadeEase;
      // Rounds off peaks the way a loud exhaust does.
      out[i] = Math.tanh(sum * voice.gain) * loudness * this.fade;
    }
  }
}

const even = (count: number): [number, 0 | 1][] => Array.from({ length: count }, (_, i) => [i / count, 0]);

/** Every other gap feeds the other pipe, except twice a cycle. That slip is the V8 burble. */
const CROSS_PLANE_V8: readonly (readonly [number, 0 | 1])[] = ([0, 1, 1, 0, 1, 0, 0, 1] as const).map((pipe, i) => [i / 8, pipe]);
const FLAT_PLANE_V8: readonly (readonly [number, 0 | 1])[] = ([0, 1, 0, 1, 0, 1, 0, 1] as const).map((pipe, i) => [i / 8, pipe]);
const EXOTIC_V10: readonly (readonly [number, 0 | 1])[] = ([0, 1, 0, 1, 0, 1, 0, 1, 0, 1] as const).map((pipe, i) => [i / 10, pipe]);
const EXOTIC_V12: readonly (readonly [number, 0 | 1])[] = ([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1] as const).map((pipe, i) => [i / 12, pipe]);

export const VOICES = {
  /** A warm, slightly busy four-cylinder. */
  hatchback: {
    idle: 820, redline: 6200, firing: even(4), puff: 0.0042, pipes: [0.0105, 0.0105], ring: 0.55,
    silencer: 1450, openAir: 420, body: [170, 5], intake: 0.5, intakeHz: 480, knock: 0, uneven: 0.2, pops: 0, gain: 0.6, level: 0.66, airBrakes: false, horn: 1,
  },
  /** A lazy, lumpy V8 that crackles when you lift. */
  muscle: {
    idle: 640, redline: 5400, firing: CROSS_PLANE_V8, puff: 0.0046, pipes: [0.0135, 0.0162], ring: 0.62,
    silencer: 1450, openAir: 280, body: [105, 7], intake: 0.6, intakeHz: 340, knock: 0, uneven: 0.34, pops: 0.7, gain: 0.42, level: 0.82, airBrakes: false, horn: 0.86,
  },
  /** A gruff straight six. */
  offroader: {
    idle: 680, redline: 4500, firing: even(6), puff: 0.005, pipes: [0.0148, 0.0148], ring: 0.58,
    silencer: 1300, openAir: 480, body: [130, 6], intake: 0.65, intakeHz: 300, knock: 0.18, uneven: 0.26, pops: 0, gain: 0.62, level: 0.76, airBrakes: false, horn: 0.92,
  },
  /** A slow, clattering diesel with air brakes. */
  bus: {
    idle: 560, redline: 2300, firing: even(6), puff: 0.0062, pipes: [0.021, 0.021], ring: 0.5,
    silencer: 1000, openAir: 520, body: [90, 7], intake: 0.55, intakeHz: 420, knock: 0.24, uneven: 0.2, pops: 0, gain: 0.75, level: 0.95, airBrakes: true, horn: 0.6,
  },
  /** One small cylinder doing its best. Fires every turn, not every other. */
  sofa: {
    idle: 700, redline: 4600, firing: [[0, 0], [0.5, 0]], puff: 0.0034, pipes: [0.0052, 0.0052], ring: 0.72,
    silencer: 1500, openAir: 260, body: [330, 6], intake: 0.3, intakeHz: 700, knock: 0.1, uneven: 0.3, pops: 0.15, gain: 0.6, level: 0.5, airBrakes: false, horn: 1.7,
  },
  /** Singing twin-pipe sports straight-six. */
  coupe: {
    idle: 780, redline: 7200, firing: even(6), puff: 0.0036, pipes: [0.0094, 0.0098], ring: 0.64,
    silencer: 1750, openAir: 340, body: [165, 6], intake: 0.62, intakeHz: 520, knock: 0, uneven: 0.16, pops: 0.35, gain: 0.54, level: 0.74, airBrakes: false, horn: 1.08,
  },
  /** Crisp flat-plane mid-engine V8 with overrun crackle. */
  gt: {
    idle: 840, redline: 8000, firing: FLAT_PLANE_V8, puff: 0.0033, pipes: [0.0086, 0.009], ring: 0.68,
    silencer: 1950, openAir: 310, body: [155, 6.5], intake: 0.68, intakeHz: 580, knock: 0, uneven: 0.18, pops: 0.65, gain: 0.46, level: 0.78, airBrakes: false, horn: 1.12,
  },
  /** High-revving Italian V10 howl. */
  supercar: {
    idle: 950, redline: 8600, firing: EXOTIC_V10, puff: 0.0029, pipes: [0.0074, 0.0078], ring: 0.72,
    silencer: 2200, openAir: 300, body: [195, 6.5], intake: 0.72, intakeHz: 680, knock: 0, uneven: 0.14, pops: 0.75, gain: 0.42, level: 0.78, airBrakes: false, horn: 1.18,
  },
  /** Flagship V12 hypercar shriek. */
  hypercar: {
    idle: 1020, redline: 9200, firing: EXOTIC_V12, puff: 0.0026, pipes: [0.0066, 0.0068], ring: 0.75,
    silencer: 2450, openAir: 320, body: [220, 6], intake: 0.75, intakeHz: 760, knock: 0, uneven: 0.1, pops: 0.55, gain: 0.38, level: 0.76, airBrakes: false, horn: 1.24,
  },
} satisfies Record<string, EngineVoice>;
