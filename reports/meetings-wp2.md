# Meetings WP2 (transcription) report

Branch `meet/wp2` in `/private/tmp/ao-meet-wp2`. Not merged, not pushed.

## Built
- `app/src/meetings/stt-core.js` - pure logic: model table (large-v3 f16 and the voice turbo q5_0 as "fast", pinned revision, size, sha256), separate `VAD_REVISION` for `ggml-silero-v5.1.2.bin`, `serverArgs` (no `-nt`, `--vad -vm`, unix-socket host plus `--port`), WAV parsing, 10 min slices with 2 s overlap, verbose_json parsing, channel merge with bleed dedupe, hallucination filter, prompt sanitizing, language window and resolution.
- `app/src/meetings/stt.js` - `createStt`: whisper-server lifecycle (idle stop), resumable sha256-checked download, one-job-at-a-time queue, 20 min request timeout, per-request prompt and language, phone chunks via `/usr/bin/afconvert` (argv, no shell) joined into `phone.wav`.
- `app/src/meetings/ipc-stt.js` - `register(deps)`: `meetings:model:status|download|remove`.
- `app/scripts/meetings-stt-smoke.mjs`, `app/test/fixtures/meetings/` (generator, 20 s two-channel sample, phone chunk).
- Tests: `app/test/meetings-stt-core.test.cjs`, `app/test/meetings-stt.test.cjs`.

## Verification
- `node --test --test-force-exit test/meetings-*.test.*`: 14 tests, 14 pass, 0 fail.
- `eslint@9 .`: clean. `tsc -p .` and `tsc -p renderer` (typescript 5.6.3): clean.
- Bugs found and fixed on the way: `parseWav` clipped to the 4096-byte header buffer (0 segments); `toLocaleLowerCase('tr')` turned `I` into `i` without dot, so `[BLANK_AUDIO]` was not filtered.

## Smoke output (large-v3 already on disk at /private/tmp/stt-bench/models)
```
model=large-v3 lang=tr segments=5 elapsed=31.7s
[00:01.0-00:04.1] Me: Merhaba, bugünkü toplantıya hoş geldiniz.
[00:04.5-00:06.9] Me: Bu hafta sürüm tarihini konuşacağız.
[00:07.1-00:11.0] Others: Teşekkürler. Yeni Eylül'den sonra yayınlanacak ve testler
[00:11.0-00:11.6] Others: yeşil.
[00:12.1-00:15.7] Me: Teşekkürler, görevi bu akşam bana atayabilirsiniz.
```
The "Others" line is English (Daniel) rendered as Turkish: one language per meeting is chosen by auto-detect, and the first speech was Turkish.

## Open issues
- Language window uses an energy gate, not Silero.
- The server always starts with `-l auto`; the language is sent per request.
- `transcribe` throws `model-missing` instead of auto-downloading the 3 GB model; the VAD model does auto-download.
- Two spec items marked "could not verify" are confirmed by the spike: per-request prompt/language works, VAD keeps original segment times.
- Prompt effect and real-meeting WER are unmeasured; the smoke uses synthetic `say` voices.
- The untracked `app/vendor` symlink exists only so the smoke finds the binary; it is not committed.
