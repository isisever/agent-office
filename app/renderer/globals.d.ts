// Renderer globals: the preload bridge (see CONTRACT.md). Detailed types can be added later.
interface Window {
  agentOffice: any
  rd: any
  rdRecover: any
  rdPointer: any
}

// Voice bridge (preload `voice`, contract v3.119 + v3.212). The bridge itself stays `any`; these name the conversation additions.
/** Options of voice.stop: 'conversation' transcribes with the conversation model, 'dictation' (default) with the settings model. */
interface VoiceStopOptions { mode?: 'conversation' | 'dictation' }
/** The payload of voice.onReply: the final reply of a chat turn sent with { voice: true }. */
interface VoiceReply { chatId: string; say: string; text: string }
/** voice.onReply(cb) returns an unsubscribe function. */
type VoiceOnReply = (cb: (reply: VoiceReply) => void) => () => void;

// AudioWorklet scope (renderer/voice-worklet.js, contract v3.119)
declare class AudioWorkletProcessor { port: MessagePort; constructor(); }
declare function registerProcessor(name: string, ctor: any): void;
declare const sampleRate: number;

// WebCodecs / insertable streams pieces the remote desktop windows use (not in the TS dom lib yet)
declare class MediaStreamTrackProcessor { constructor(init: { track: MediaStreamTrack }); readable: ReadableStream<any>; }
