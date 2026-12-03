# Live dictation

Local, live speech-to-text for the DeepSeek Harness chat composer.

Click the microphone between the model selector and Send, speak, and the
recognized words are typed into the current draft. A floating transcript shows
the words while you speak. Click Stop to insert the final phrase.

## How it works

- **Audio**: `getUserMedia` captures the microphone through the Web Audio API
  at the device rate. ScriptProcessor blocks are collected in memory.
- **Live words**: every ~1.4 seconds the current unfinished utterance is sent
  to the local SenseVoice recognizer for a fresh transcript. That transcript is
  shown in the floating panel and is never inserted twice.
- **Auto-typing**: when the speaker pauses for about half a second (or reaches
  the 15-second segment cap), the finished utterance is transcribed once and
  inserted into the draft through the Conversation `inputActions` API. The
  caret moves with it, so the next phrase appends naturally.
- **Final chunk**: Stop flushes the last utterance, waits for the queue to
  drain, and keeps the transcript panel visible briefly.
- **Safety**: switching Session, hiding the page, window blur while listening,
  or Escape cancels capture. Any text already inserted stays in the draft. If
  the draft changed under the recorder, the pending transcript is kept and an
  **Insert** action is offered instead of writing at a stale caret.

## Requirements

This plugin uses the speech Remote mounted by the built-in
`@deepseek-ai/dsh-experimental-voice-input-bundle`, which must stay enabled.
It supplies:

- `speech-to-text` service
- `speech-to-text-sensevoice` local provider
- `speech-to-text` Remote (`remote.speech`)

The stock microphone trigger is hidden by this plugin, because both controls
share the same speech service. Provider settings, language, microphone device,
and model preparation remain in **Plugins → Voice Input**.

The SenseVoice INT8 model, tokens, and Silero VAD are cached at:

```
%USERPROFILE%\.dsh\speech-to-text\sensevoice\models\
  sensevoice-onnx\model.int8.onnx
  sensevoice-onnx\tokens.txt
  silero\silero_vad.onnx
```

## Files

| File | Role |
| --- | --- |
| `package.json` | Bundle manifest, Client entry, load order |
| `cordis.patch.yml` | Inserts the plugin row into the profile |
| `index.js` | Host half (no Host work) |
| `client.js` | Capture, chunked recognition, draft insertion, panel, styles |
| `locale/en.json` | Plugin Manager title and description |
| `icon.svg` | Plugin icon |

## Notes

- Recognition is local to the machine running DSH. Audio never enters a model
  request; only the text you leave in the draft is sent when you submit.
- The provider is CPU-only. Partials are best-effort and may change between
  updates; only finalized utterances are inserted.
- The first use of the local provider loads the 239 MB model into the Host
  process. Later recordings reuse the cached model.
