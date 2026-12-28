import { FIRST_CAR } from "./cars";
import type { EngineVoice } from "./engine-synth";
import carWorkletUrl from "./car-worklet?worker&url";
import type { VehicleTelemetry } from "./vehicle";

/**
 * Everything you hear, made in code: no sound files at all.
 *
 * The engine and the tyres run in an audio worklet (`car-worklet.ts`). Road and
 * wind are a deep roar with no hiss in it: anything brighter sounds like static. One-off
 * sounds (crashes, horns, chimes) are built when they happen.
 */

const MASTER_LEVEL = 0.55;
/** Seconds the engine backs off for while a gear goes in. */
const SHIFT_DIP = 0.13;
/** Scraping along a wall is a collision every step; it must not be a crash every step. */
const CRASH_GAP = 0.11;

interface NoiseLayer {
  filter: BiquadFilterNode;
  gain: GainNode;
}

export class CarAudio {
  private car: EngineVoice = FIRST_CAR.voice;
  private context: AudioContext | null = null;
  private engine: AudioWorkletNode | null = null;
  private tyres: AudioWorkletNode | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  /** Noise with the top taken off, for the road and the wind. */
  private roar!: AudioBuffer;
  private rumble!: NoiseLayer;
  private wind!: NoiseLayer;
  private rainLayer!: NoiseLayer;
  private sirenA: OscillatorNode | null = null;
  private sirenB: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPhase = 0;
  private started = false;
  private muted = false;
  /** Auto-pause ducking: independent of the user's mute toggle. */
  private ducked = false;
  private suspendTimer = 0;
  private lastRain = -1;

  private lastClatter = 0;
  private lastCrash = 0;
  private lastCrashLevel = 0;
  private lastUpdate = 0;
  private lastRpm = 0;
  private lastGear = 1;
  private shiftUntil = 0;
  /** 0 while the revs are climbing, 1 once they have held steady for a while. */
  private settled = 0;
  private rolling = false;

  set voice(voice: EngineVoice) {
    this.car = voice;
    this.rolling = false;
    this.engine?.port.postMessage(voice);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Must be called from a user gesture — browsers block audio otherwise. */
  start(): void {
    if (this.started) {
      if (this.context && this.context.state === "suspended" && !this.muted && !this.ducked) {
        void this.context.resume();
      }
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    this.started = true;
    const ctx = new Ctor();
    this.context = ctx;

    // Catches the moments when a crash, a horn and full throttle land together.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.18;
    limiter.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = this.muted || this.ducked ? 0 : MASTER_LEVEL;
    this.master.connect(limiter);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const channel = this.noise.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = Math.random() * 2 - 1;

    // Brown noise, faded over its own seam so the loop has no click.
    const seam = ctx.sampleRate;
    const walk = new Float32Array(ctx.sampleRate * 7);
    for (let i = 1; i < walk.length; i++) walk[i] = walk[i - 1] * 0.985 + (Math.random() * 2 - 1) * 0.14;
    this.roar = ctx.createBuffer(1, walk.length - seam, ctx.sampleRate);
    const deep = this.roar.getChannelData(0);
    for (let i = 0; i < deep.length; i++) {
      const t = Math.min(1, i / seam);
      deep[i] = walk[i] * Math.sqrt(t) + (t < 1 ? walk[deep.length + i] * Math.sqrt(1 - t) : 0);
    }

    this.rumble = this.layer("lowpass", 90, 0.6, this.roar);
    this.wind = this.layer("lowpass", 160, 0.4, this.roar);
    this.rainLayer = this.layer("bandpass", 1150, 0.35);
    this.startSiren(ctx);

    void this.startCar(ctx);
  }

  /** Low, rough two-tone mechanical fire siren, muted at zero gain until needed. */
  private startSiren(ctx: AudioContext): void {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 760;
    filter.Q.value = 0.85;

    const tremolo = ctx.createGain();
    tremolo.gain.value = 0.88;
    const rotor = ctx.createOscillator();
    rotor.type = "triangle";
    rotor.frequency.value = 24;
    const rotorDepth = ctx.createGain();
    rotorDepth.gain.value = 0.12;
    rotor.connect(rotorDepth).connect(tremolo.gain);
    rotor.start();

    const gain = ctx.createGain();
    gain.gain.value = 0;

    const a = ctx.createOscillator();
    a.type = "sawtooth";
    a.frequency.value = 310;
    const b = ctx.createOscillator();
    b.type = "sawtooth";
    b.frequency.value = 310;
    b.detune.value = 9;

    a.connect(filter);
    b.connect(filter);
    filter.connect(tremolo).connect(gain).connect(this.master);
    a.start();
    b.start();

    this.sirenA = a;
    this.sirenB = b;
    this.sirenGain = gain;
  }

  /** Distance-faded fire-engine siren. Pass null to silence cleanly. */
  setSiren(distance: number | null, dt = 0): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || !this.sirenGain || !this.sirenA || !this.sirenB) return;
    const now = ctx.currentTime;
    if (distance === null || distance >= 150) {
      this.sirenGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }
    this.sirenPhase += Math.max(0, dt);
    const high = Math.floor(this.sirenPhase / 0.55) % 2 === 1;
    const hz = high ? 405 : 310;
    const falloff = 1 - distance / 150;
    const level = 0.075 * falloff * falloff;
    this.sirenA.frequency.setTargetAtTime(hz, now, 0.03);
    this.sirenB.frequency.setTargetAtTime(hz, now, 0.03);
    this.sirenGain.gain.setTargetAtTime(level, now, 0.06);
  }

  private async startCar(ctx: AudioContext): Promise<void> {
    // Only offered on https and localhost. Without it you still hear the rest.
    if (!ctx.audioWorklet) return;
    try {
      await ctx.audioWorklet.addModule(carWorkletUrl);
      this.engine = new AudioWorkletNode(ctx, "engine", {
        numberOfInputs: 0,
        outputChannelCount: [1],
        processorOptions: { voice: this.car },
      });
      this.engine.connect(this.master);
      this.tyres = new AudioWorkletNode(ctx, "tyres", { numberOfInputs: 0, outputChannelCount: [1] });
      this.tyres.connect(this.master);
    } catch (error) {
      console.warn("The engine and tyre sounds could not start.", error);
    }
  }

  /** Silent, endless noise through one filter, ready to be turned up. */
  private layer(type: BiquadFilterType, frequency: number, q: number, buffer = this.noise): NoiseLayer {
    const ctx = this.context!;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(this.master);
    // Each layer starts somewhere else in the loop, so they don't move together.
    source.start(0, Math.random() * 4);
    return { filter, gain };
  }

  /** A crash: a thud, a crunch, and bent metal ringing. Hard ones shed glass. */
  crash(strength: number): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const level = Math.min(1, strength);
    if (now - this.lastCrash < CRASH_GAP && level < this.lastCrashLevel * 1.5) return;
    this.lastCrash = now;
    this.lastCrashLevel = level;

    this.ring(95 + Math.random() * 20, 42, 0.75 * level, 0.2 + level * 0.1);
    this.noiseBurst("lowpass", 500 + level * 900, 0.8 * level, 0.1 + level * 0.16);
    this.noiseBurst("bandpass", 1500 + Math.random() * 500, 0.22 * level, 0.07 + level * 0.12);
    // Panels ring at pitches that don't belong together, which is what says metal.
    for (const pitch of [213, 347, 571, 892]) {
      const hz = pitch * (0.9 + Math.random() * 0.2);
      this.ring(hz, hz * 0.97, (0.09 * level * 213) / pitch + 0.02 * level, 0.1 + Math.random() * 0.16);
    }
    if (level > 0.55) {
      for (let i = 0; i < 7; i++) {
        const hz = 2300 + Math.random() * 2600;
        this.ring(hz, hz, 0.018 * level, 0.05 + Math.random() * 0.07, 0.05 + Math.random() * 0.4);
      }
    }
  }

  /** Light clatter for a prop going over. A row of them is a rattle, not a roar. */
  clatter(): void {
    const now = this.context?.currentTime ?? 0;
    if (now - this.lastClatter < 0.07) return;
    this.lastClatter = now;
    this.noiseBurst("bandpass", 1500, 0.16, 0.07);
    const hz = 420 + Math.random() * 380;
    this.ring(hz, hz * 0.94, 0.09, 0.09);
    this.ring(hz * 1.63, hz * 1.6, 0.05, 0.07, 0.05);
  }

  splash(): void {
    this.noiseBurst("bandpass", 700, 0.7, 0.9);
  }

  private noiseBurst(type: BiquadFilterType, frequency: number, level: number, seconds: number): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(now, Math.random() * 2.5, seconds + 0.05);
  }

  /** One struck note that dies away, sliding from one pitch to another. */
  private ring(from: number, to: number, level: number, seconds: number, wait = 0): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || level < 0.002) return;
    const at = ctx.currentTime + wait;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + seconds);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.001, at + seconds);
    osc.connect(gain).connect(this.master);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
  }

  /** Two-tone car horn. `pitch` separates yours from everyone else's. */
  horn(level = 0.18, pitch = 1, seconds = 0.35): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.02);
    gain.gain.setValueAtTime(level, now + seconds - 0.05);
    gain.gain.linearRampToValueAtTime(0, now + seconds);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1500;
    filter.connect(gain).connect(this.master);
    for (const f of [392, 494]) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = f * pitch;
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + seconds);
    }
  }

  /** Rising notes for checkpoints, countdowns and finishes. */
  chime(notes: number[], spacing = 0.09, level = 0.16): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    notes.forEach((frequency, i) => {
      const at = ctx.currentTime + i * spacing;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(level, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.32);
      osc.connect(gain).connect(this.master);
      osc.start(at);
      osc.stop(at + 0.35);
    });
  }

  /** Deep, brassy ship horn for the cargo barge and distant harbour replies. */
  foghorn(level = 0.2, pitch = 1, seconds = 1.0, wait = 0): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || level < 0.005) return;
    const at = ctx.currentTime + wait;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 260 * Math.max(0.8, pitch);
    filter.Q.value = 1.1;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + 0.09);
    gain.gain.setValueAtTime(level * 0.9, at + Math.max(0.12, seconds - 0.18));
    gain.gain.linearRampToValueAtTime(0, at + seconds);
    filter.connect(gain).connect(this.master);

    for (const [hz, detune] of [[74, 0], [110.5, 7]] as const) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = hz * pitch;
      osc.detune.value = detune;
      osc.connect(filter);
      osc.start(at);
      osc.stop(at + seconds + 0.04);
    }
  }

  /** Three-note call-and-response across the river. */
  harbourEcho(): void {
    this.foghorn(0.2, 1.0, 0.8, 0.32);
    this.foghorn(0.14, 1.46, 0.62, 1.05);
    this.foghorn(0.11, 0.86, 0.72, 1.72);
  }

  /** Short, low, rough comical quack — nasal filtered sawtooth, never a pure whistle. */
  quack(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    for (const offset of [0, 0.21]) {
      const at = ctx.currentTime + offset;
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(255, at);
      osc.frequency.exponentialRampToValueAtTime(148, at + 0.14);

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(780, at);
      bp.frequency.exponentialRampToValueAtTime(440, at + 0.14);
      bp.Q.value = 3.0;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.22, at + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.002, at + 0.15);

      osc.connect(bp).connect(gain).connect(this.master);
      osc.start(at);
      osc.stop(at + 0.17);
    }
  }

  /** Warm brass service-counter bell tap (inharmonic, low-mid, short). */
  shopBell(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const at = ctx.currentTime;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1500;
    filter.connect(this.master);
    for (const [hz, amp, dur] of [[520, 0.14, 0.3], [815, 0.08, 0.22], [1240, 0.05, 0.14]] as const) {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = hz;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(amp, at + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, at + dur);
      osc.connect(gain).connect(filter);
      osc.start(at);
      osc.stop(at + dur + 0.02);
    }
  }

  /** Short low-mid pneumatic roller puff + fresh-coat chime (no static hiss). */
  spray(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const at = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(95, at);
    osc.frequency.exponentialRampToValueAtTime(165, at + 0.22);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(340, at);
    lp.frequency.linearRampToValueAtTime(760, at + 0.12);
    lp.frequency.linearRampToValueAtTime(280, at + 0.26);
    lp.Q.value = 1.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.14, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.002, at + 0.27);
    osc.connect(lp).connect(gain).connect(this.master);
    osc.start(at);
    osc.stop(at + 0.3);

    this.chime([392, 523], 0.09, 0.13);
  }

  /** Drive-through garage fix: warm bell + quick pneumatic zip + clean chord. */
  repair(): void {
    this.shopBell();
    this.noiseBurst("bandpass", 920, 0.16, 0.18);
    this.chime([523, 659, 784], 0.075, 0.14);
  }

  /** One dull stamp for a traffic fine. */
  fine(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    this.ring(196, 150, 0.14, 0.12);
  }

  /** Warm low-mid fountain arpeggio. */
  fountainShow(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1100;
    filter.connect(this.master);
    [294, 370, 440, 587, 440].forEach((hz, i) => {
      const at = ctx.currentTime + i * 0.11;
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = hz;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.14, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.36);
      osc.connect(gain).connect(filter);
      osc.start(at);
      osc.stop(at + 0.38);
    });
  }

  /** Soft ambient rain patter (0 = dry, 1 = open road rain, 0.2 = muffled in tunnel). */
  setRain(level: number): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || !this.rainLayer) return;
    const clamped = Math.max(0, Math.min(1, level));
    if (Math.abs(clamped - this.lastRain) < 0.01) return;
    this.lastRain = clamped;
    this.set(this.rainLayer, clamped * 0.042, 950 + clamped * 420);
  }

  /** Auto-pause ducks the master to zero and suspends AudioContext so audio uses 0% CPU. */
  setDucked(ducked: boolean): void {
    this.ducked = ducked;
    this.syncAudioPower(0.05);
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.syncAudioPower(0.02);
    return this.muted;
  }

  private syncAudioPower(fade: number): void {
    const ctx = this.context;
    if (!ctx || !this.master) return;
    clearTimeout(this.suspendTimer);
    const silent = this.muted || this.ducked;
    if (silent) {
      if (ctx.state === "running") {
        this.master.gain.setTargetAtTime(0, ctx.currentTime, fade);
        this.suspendTimer = window.setTimeout(() => {
          if ((this.muted || this.ducked) && ctx.state === "running") void ctx.suspend();
        }, Math.round(fade * 3500));
      }
    } else {
      if (ctx.state === "suspended") void ctx.resume();
      this.master.gain.setTargetAtTime(MASTER_LEVEL, ctx.currentTime, fade);
    }
  }

  update(telemetry: VehicleTelemetry): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const dt = Math.min(0.1, now - this.lastUpdate);
    this.lastUpdate = now;
    if (dt <= 0) return;

    const { rpm, gear, speed } = telemetry;
    const throttle = Math.min(1, Math.abs(telemetry.throttle));

    if (gear !== this.lastGear) {
      if (speed > 2) this.shiftUntil = now + SHIFT_DIP;
      this.lastGear = gear;
    }
    // Holding one speed with your foot down is tiring to listen to, so the engine
    // relaxes a little until the revs move again.
    const steady = Math.abs(rpm - this.lastRpm) / dt < 220 && rpm > 1500;
    this.lastRpm = rpm;
    this.settled += ((steady ? 1 : 0) - this.settled) * (1 - Math.exp(-dt / (steady ? 2.5 : 0.35)));

    const engine = this.engine;
    if (engine) {
      // The physics has no clutch. Slipping one is what pulling away sounds like.
      const pullingAway = gear === 1 || gear === -1 ? 900 + throttle * 1300 : 0;
      const load = now < this.shiftUntil ? 0.05 : throttle * (1 - 0.4 * this.settled);
      engine.parameters.get("revs")!.value = Math.max(rpm, pullingAway);
      engine.parameters.get("load")!.value = load;
    }

    const grounded = telemetry.wheelsOnGround / 4;
    const pace = Math.min(1, speed / 42);
    // Wind comes and goes a little, or it turns into plain static.
    const gust = 1 + 0.18 * Math.sin(now * 0.9) + 0.12 * Math.sin(now * 2.3 + 1);
    this.set(this.rumble, pace * 0.2 * grounded, 80 + pace * 60);
    this.set(this.wind, pace * pace * 0.09 * gust, 130 + pace * 110 * gust);

    const slip = Math.min(1, Math.max(0, (telemetry.slip - 0.3) / 0.5)) * Math.min(1, speed / 6);
    // Only a car going sideways is heard. The brake key is all or nothing, so every
    // ordinary stop skids a little, and a noise each time soon gets tiring.
    const sideways = Math.min(1, Math.max(0, Math.abs(telemetry.sideslip) - 0.04) / 0.3);
    if (this.tyres) {
      this.tyres.parameters.get("slide")!.value = slip * sideways;
      this.tyres.parameters.get("pace")!.value = pace;
    }

    if (speed > 3) this.rolling = true;
    else if (this.rolling && speed < 0.4) {
      this.rolling = false;
      if (this.car.airBrakes) this.noiseBurst("bandpass", 1900, 0.09, 0.35);
    }
  }

  private set(layer: NoiseLayer, level: number, frequency: number): void {
    const now = this.context!.currentTime;
    layer.gain.gain.setTargetAtTime(level, now, 0.06);
    layer.filter.frequency.setTargetAtTime(frequency, now, 0.08);
  }
}
