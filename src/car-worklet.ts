import { EngineSynth, type EngineVoice } from "./engine-synth";
import { TyreSynth } from "./tyre-synth";

/** Runs the engine and the tyres on the browser's audio thread, away from the game loop. */

// TypeScript has no types for the inside of a worklet.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class EngineProcessor extends AudioWorkletProcessor {
  static readonly parameterDescriptors = [
    { name: "revs", defaultValue: 900, minValue: 0, maxValue: 10000, automationRate: "k-rate" },
    { name: "load", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
  ];

  private readonly synth: EngineSynth;

  constructor(options: { processorOptions: { voice: EngineVoice } }) {
    super();
    this.synth = new EngineSynth(sampleRate, options.processorOptions.voice);
    this.port.onmessage = (event: MessageEvent<EngineVoice>) => this.synth.setVoice(event.data);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    this.synth.process(outputs[0][0], parameters.revs[0], parameters.load[0]);
    return true;
  }
}

class TyreProcessor extends AudioWorkletProcessor {
  static readonly parameterDescriptors = [
    { name: "slide", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
    { name: "pace", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
  ];

  private readonly synth = new TyreSynth(sampleRate);

  process(_inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    this.synth.process(outputs[0][0], parameters.slide[0], parameters.pace[0]);
    return true;
  }
}

registerProcessor("engine", EngineProcessor);
registerProcessor("tyres", TyreProcessor);
