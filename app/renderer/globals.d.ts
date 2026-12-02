// Renderer globals: the preload bridge (see CONTRACT.md). Detailed types can be added later.
interface Window {
  agentOffice: any
  rd: any
}

// AudioWorklet scope (renderer/voice-worklet.js, contract v3.119)
declare class AudioWorkletProcessor { port: MessagePort; constructor(); }
declare function registerProcessor(name: string, ctor: any): void;
declare const sampleRate: number;

// WebCodecs / insertable streams pieces the remote desktop windows use (not in the TS dom lib yet)
declare class MediaStreamTrackProcessor { constructor(init: { track: MediaStreamTrack }); readable: ReadableStream<any>; }
