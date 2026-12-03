// v3.215 a phone voice turn (a ctl-send with voice: true) is settled by the same FIFO turn queue as the desktop's own voice
// conversation (VOICE_SAY.createTurnQueue, settled in main.js through dispatchVoiceReply): with its spoken reply, or with an
// EMPTY reply when it errored, was stopped or the process exited. This module only covers a turn that never enters the queue
// (non-GUI chat, refused, dropped): its sink is told "nothing to say" at once so the phone goes back to listening.
'use strict';

const EMPTY = Object.freeze({ say: '', text: '' });

/** A turn that never started: tell its sink at once. */
function refuse(sink) { if (typeof sink === 'function') { try { sink(EMPTY); } catch (e) { console.error('voice sink:', e.message); } } }

module.exports = { refuse, EMPTY };
