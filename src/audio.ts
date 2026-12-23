import { FIRST_CAR, type EngineVoice } from "./cars";
import type { VehicleTelemetry } from "./vehicle";

/**
 * Synthesised engine and tyre noise — no audio assets at all.
 *
 * Phase 0 does not need a recorded engine; it needs *feedback*. Pitch tracking
 * rpm tells you instantly whether the gearing is sensible, and the screech layer
 * tells you when a tyre has let go without having to watch the telemetry. Real
 * sampled audio is a Phase 5 job.
 *
 * Two detuned saws plus a sub, through a lowpass whose cutoff opens with load,
 * is roughly the cheapest thing that reads as an engine.
 */

export class EngineAudio {
  voice: EngineVoice = FIRST_CAR.voice;

  private lastClatter = 0;
  private context: AudioContext | null = null;
  private saw!: OscillatorNode;
  private sawDetune!: OscillatorNode;
  private sub!: OscillatorNode;
  private filter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private screechGain!: GainNode;
  private screechFilter!: BiquadFilterNode;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private started = false;
  private muted = false;
  /** Auto-pause ducking: independent of the user's mute toggle. */
  private ducked = false;

  /** Must be called from a user gesture — browsers block audio otherwise. */
  start(): void {
    if (this.started) return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    this.started = true;
    const ctx = new Ctor();
    this.context = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    this.filter = ctx.createBiquadFilter();
    this.filter.type = "lowpass";
    this.filter.frequency.value = 900;
    this.filter.Q.value = 3;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.filter.connect(this.engineGain).connect(this.master);

    this.saw = ctx.createOscillator();
    this.saw.type = "sawtooth";
    this.sawDetune = ctx.createOscillator();
    this.sawDetune.type = "sawtooth";
    this.sawDetune.detune.value = 14;
    this.sub = ctx.createOscillator();
    this.sub.type = "square";

    const subGain = ctx.createGain();
    subGain.gain.value = 0.4;
    this.sub.connect(subGain).connect(this.filter);
    this.saw.connect(this.filter);
    this.sawDetune.connect(this.filter);

    this.saw.start();
    this.sawDetune.start();
    this.sub.start();

    // Tyre screech: filtered white noise from a looping buffer.
    const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const channel = noiseBuffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = Math.random() * 2 - 1;
    this.noise = noiseBuffer;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = "bandpass";
    this.screechFilter.frequency.value = 1800;
    this.screechFilter.Q.value = 5.5;

    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0;
    noise.connect(this.screechFilter).connect(this.screechGain).connect(this.master);
    noise.start();
  }

  /** A crunch for impacts: a low thump under a burst of filtered noise. */
  crash(strength: number): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const level = Math.min(1, strength);
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.frequency.setValueAtTime(120, now);
    thump.frequency.exponentialRampToValueAtTime(38, now + 0.18);
    thumpGain.gain.setValueAtTime(0.7 * level, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    thump.connect(thumpGain).connect(this.master);
    thump.start(now);
    thump.stop(now + 0.26);
    this.noiseBurst(1400 + level * 1200, 0.45 * level, 0.12 + level * 0.25);
  }

  /** Light clatter for a prop going over. A row of them is a rattle, not a roar. */
  clatter(): void {
    const now = this.context?.currentTime ?? 0;
    if (now - this.lastClatter < 0.07) return;
    this.lastClatter = now;
    this.noiseBurst(2600, 0.16, 0.09);
  }

  splash(): void {
    this.noiseBurst(700, 0.7, 0.9);
  }

  private noiseBurst(frequency: number, level: number, seconds: number): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = frequency;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(now, Math.random() * 1.2, seconds + 0.05);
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
    filter.frequency.value = 2200;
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

  /** Auto-pause ducks the master to zero; resumes respect the mute toggle. */
  setDucked(ducked: boolean): void {
    this.ducked = ducked;
    if (this.master) {
      this.master.gain.setTargetAtTime(this.muted || this.ducked ? 0 : 0.55, this.context!.currentTime, 0.05);
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.master) {
      this.master.gain.setTargetAtTime(this.muted || this.ducked ? 0 : 0.55, this.context!.currentTime, 0.02);
    }
    return this.muted;
  }

  update(telemetry: VehicleTelemetry): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;

    const now = ctx.currentTime;
    // Firing frequency of a four-stroke: rpm/60 × cylinders/2.
    const fundamental = (telemetry.rpm / 60) * (this.voice.cylinders / 2) * this.voice.pitch;
    this.saw.frequency.setTargetAtTime(fundamental, now, 0.02);
    this.sawDetune.frequency.setTargetAtTime(fundamental * 1.005, now, 0.02);
    this.sub.frequency.setTargetAtTime(fundamental * 0.5, now, 0.03);

    // Under load the engine is brighter and louder; off-throttle it goes soft.
    const load = Math.min(1, telemetry.throttle * 0.85 + 0.15);
    const rpmFactor = Math.min(1, telemetry.rpm / 7200);
    this.filter.frequency.setTargetAtTime(500 + load * 2600 + rpmFactor * 1800, now, 0.05);
    this.engineGain.gain.setTargetAtTime((0.06 + load * 0.16) * this.voice.level, now, 0.04);

    const screech = telemetry.slip > 0.3 ? Math.min(1, (telemetry.slip - 0.3) / 0.5) : 0;
    // Screeching only makes sense while actually moving.
    const moving = Math.min(1, telemetry.speed / 6);
    this.screechGain.gain.setTargetAtTime(screech * moving * 0.14, now, 0.05);
    this.screechFilter.frequency.setTargetAtTime(1500 + screech * 900, now, 0.08);
  }
}
