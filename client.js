/**
 * Client half of the Voice Stack dictation bundle.
 *
 * Behaviour (this replaces the earlier live-highlight recorder):
 *
 * - One microphone control between the model selector and Send. While you
 *   speak it shows a compact status line, a level waveform and the clock — the
 *   message draft is **not** touched and nothing is highlighted.
 * - Nothing is inserted until Stop. Then the whole transcript is inserted once,
 *   as a single undo step, at the caret captured when recording began.
 * - Switching to another app or tab never stops capture: window blur,
 *   `pagehide`, and `visibilitychange` are deliberately not listened to.
 * - No floating overlay is registered, so speaking never changes the chat's
 *   appearance.
 * - A "Voice" sidebar panel shows recognizer health, the transcript, and
 *   settings (language, microphone, insertion mode).
 *
 * Shared logic (recorder, segmenter, text helpers) comes from the bundled
 * `voiceCore` object injected by the build.
 */
const PLUGIN_ID = '@local/voice-dictation';
const PANEL_ID = 'voice-dictation';
const PREFS_KEY = 'dsh.voice-dictation.prefs';

window.__ModuleLoader__.load({
  id: PLUGIN_ID,
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState, useSyncExternalStore } = React;

    /* Browser bundle: Node built-ins are omitted. */
/* ---- packages/core/src/text.mjs ---- */
/**
 * Small, dependency-free helpers shared by every Voice Stack host.
 *
 * These modules are bundled verbatim into the DSH plugin (`voice-dictation`),
 * the Electron renderer, and the web app, so they must not import anything and
 * must not touch globals at module scope.
 */

/** Target sample rate of the recognizer (SenseVoice / Silero VAD). */
const TARGET_RATE = 16000;

/** Characters that do not take a separating space, and punctuation that hugs. */
const CJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_PUNCT = /[，。！？、；：]/;
const NO_LEADING_SPACE = /^[.,!?;:)\]}%…—，。！？、；：）》」』】]/;

/** True when `value` starts with a CJK ideograph, kana, or hangul syllable. */
function isCjk(value) {
  return CJK.test(value);
}

/** True when the character must not be preceded by a space when appended. */
function hugsLeft(char) {
  return !char || /\s/.test(char) || CJK.test(char) || NO_LEADING_SPACE.test(char);
}

/**
 * Join a base string and an addition with the separator the scripts imply.
 * Latin words get one space; Chinese, Japanese, and closing punctuation do not.
 */
function joinText(base, addition) {
  if (!base) return addition || '';
  if (!addition) return base;
  if (/\s$/.test(base) || /^\s/.test(addition)) return base + addition;
  if (CJK.test(base.slice(-1)) || CJK.test(addition[0]) || CJK_PUNCT.test(addition[0])) {
    return base + addition;
  }
  return base + ' ' + addition;
}

/**
 * Prefix text with a space when it is inserted after existing content that
 * ends in a Latin character. `span` is the editor span captured earlier; when
 * it starts at offset 0 the draft is empty and no space is added.
 */
function prepareInsertion(text, span) {
  if (!text) return text;
  if (!span || !span.start) return text;
  return hugsLeft(text[0]) ? text : ' ' + text;
}

/** `mm:ss` for elapsed capture time. */
function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const rest = String(total % 60).padStart(2, '0');
  return minutes + ':' + rest;
}

/** Normalize whitespace, math/numbers/dots, and voice commands between segments. */
function tidyTranscript(text) {
  let out = String(text || '')
    .replace(/\bcommma\b/gi, 'comma')
    .replace(/\bfilesles\b/gi, 'files')
    .replace(/\betc cea\b/gi, 'etc.')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, (m, d, ch) => (/^(st|nd|rd|th|s|ms|k|khz|hz|mb|gb|px|x)$/i.test(ch) ? m : `${d} ${ch}`));

  const numMap = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  out = out.replace(/\b(\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:point|dot)\s+(\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi,
    (m, l, r) => `${/^\d+$/.test(l) ? l : numMap[l.toLowerCase()]}.${/^\d+$/.test(r) ? r : numMap[r.toLowerCase()]}`
  );
  out = out.replace(/\b([a-zA-Z0-9_-]+)\s+dot\s+(pdf|md|txt|js|ts|tsx|jsx|py|json|html|css|exe|zip|png|jpg|svg|csv|yml|yaml|com|org|net|io|ai|dev|app)\b/gi,
    (m, n, ext) => (/^(and|or|the|a|an|in|on|at|to|of|is|was|for|with|this|that)$/i.test(n) ? m : `${n.toLowerCase()}.${ext.toLowerCase()}`)
  );
  out = out
    .replace(/\b(?:is\s+)?equal\s+to\b|\bequals\b/gi, ' = ')
    .replace(/\bplus\b/gi, ' + ')
    .replace(/\bminus\b(?=\s*[\d(a-zA-Z])/gi, ' - ')
    .replace(/\b(\d+(?:\.\d+)?)\s+percent\b/gi, '$1%')
    .replace(/\b(?:new|next)\s+paragraph\b[.,]?/gi, '\n\n')
    .replace(/\b(?:new|next)\s+line\b[.,]?/gi, '\n')
    .replace(/\bquestion\s+mark\b/gi, '?')
    .replace(/\bexclamation\s+(?:mark|point)\b/gi, '!')
    .replace(/\bcomma\b/gi, ',');

  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s+([,;!?，。！？；：]|\.(?![a-zA-Z0-9]))/g, '$1').replace(/^[\s,.;:!?，。！？；：]+|[\s]+$/g, '').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Word/character count used by analytics (CJK counts characters, Latin counts words). */
function countWords(text) {
  const value = String(text || '').trim();
  if (!value) return 0;
  const cjk = value.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
  const latin = value.replace(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/[A-Za-z0-9][A-Za-z0-9'’.-]*/g);
  return (cjk ? cjk.length : 0) + (latin ? latin.length : 0);
}

/** Local calendar day key, `YYYY-MM-DD`. */
function dayKey(date) {
  const value = date instanceof Date ? date : new Date(date || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate());
}

/** ISO week key, `YYYY-Www`, for weekly prompt updates. */
function weekKey(date) {
  const value = new Date(date instanceof Date ? date.getTime() : date || Date.now());
  const target = new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
  return target.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}

/** Convert a stored timestamp to `Date`, or `null`. */
function toDate(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/* ---- packages/core/src/pcm.mjs ---- */
/**
 * PCM utilities: resampling, WAV encode/decode, level metering, and the
 * silence-segmentation state machine used by both hosts.
 */

/** Target sample rate of the recognizer (SenseVoice / Silero VAD). */
const TARGET_RATE = 16000;

/** Linear-interpolation resampler. Good enough for 44.1k/48k -> 16k speech. */
function resample(input, fromRate, toRate) {
  if (!input || input.length === 0) return new Float32Array(0);
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(length);
  const last = input.length - 1;
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const left = Math.min(last, Math.floor(position));
    const right = Math.min(last, left + 1);
    const fraction = position - left;
    output[index] = input[left] * (1 - fraction) + input[right] * fraction;
  }
  return output;
}

/** Encode mono 16-bit PCM into a canonical WAV container. */
function encodeWav(samples, sampleRate = TARGET_RATE) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const ascii = (offset, value) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(bytes);
}

/**
 * Decode a canonical 16 kHz mono PCM16 WAV into float samples.
 * Throws on inconsistent headers, matching the Host-side validator.
 */
function decodeWav(bytes) {
  const view = new DataView(bytes.buffer ? bytes.buffer : bytes, bytes.byteOffset || 0, bytes.byteLength);
  const tag = (offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (view.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ') {
    throw new Error('Not a WAV file');
  }
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  const bits = view.getUint16(34, true);
  if (channels !== 1 || bits !== 16) throw new Error('Expected mono 16-bit WAV');
  const dataSize = view.getUint32(40, true);
  const available = Math.min(dataSize, view.byteLength - 44);
  const samples = new Float32Array(Math.floor(available / 2));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(44 + index * 2, true) / 32768;
  }
  return { samples, sampleRate: rate };
}

/** Root-mean-square level of a block, clamped to a 0..1 display range. */
function rms(block) {
  let sum = 0;
  for (let index = 0; index < block.length; index += 1) sum += block[index] * block[index];
  return Math.sqrt(sum / Math.max(1, block.length));
}

/** Concatenate Float32 chunks. */
function concat(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const output = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/** Slice `[start, end)` out of a buffer, clamped. */
function slice(samples, start, end) {
  const from = Math.max(0, Math.min(samples.length, Math.floor(start)));
  const to = Math.max(from, Math.min(samples.length, Math.floor(end)));
  return samples.slice(from, to);
}

/**
 * Append-only sample buffer with a cheap trailing-history retention window.
 * Used by the streamer to trim memory without copying the whole tail each time.
 */
function trimLeading(samples, keepSamples) {
  const keep = Math.max(0, Math.min(samples.length, Math.floor(keepSamples)));
  if (keep === 0) return new Float32Array(0);
  if (keep >= samples.length) return samples;
  return samples.slice(samples.length - keep);
}

/** Base64-encode bytes for the speech Remote's JSON transport. */export function toBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

/** Decode base64 back into bytes (used by tests and the web host). */
function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/* ---- packages/core/src/onnx-recognizer.mjs ---- */
/**
 * In-page SenseVoice recognizer.
 *
 * Model files are fetched from the host-provided map of routes and executed
 * with onnxruntime-web. Nothing is downloaded from the internet: the desktop
 * host serves the same bytes DSH already cached, so starting dictation can
 * never raise an install dialog.
 *
 * The same module powers `VoiceEngine` in the Electron renderer, the mobile
 * app, and the DSH plugin.
 */

/** Supported SenseVoice language hints. */
const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'];

/**
 * @param {object} baseConfig
 * @param {{gateway?: string} & Record<string, string|Function>} baseConfig.ort onnxruntime-web module
 * @param {string} baseConfig.wasmBase
 * @param {(name: string) => string} routes returns URL for a model asset name
 * @param {'auto'|'zh'|'en'|'yue'|'ja'|'ko'} [language]
 * @param {number} [threads]
 */
function createOnnxRecognizer(config) {
  const ort = config.ort;
  const route = typeof config.routes === 'function' ? config.routes : (name) => config.routes[name];
  let sessionPromise = null;
  let session = null;

  if (ort && ort.env && ort.env.wasm) {
    ort.env.wasm.numThreads = Math.max(1, config.threads || Math.min(4, (globalThis.navigator && globalThis.navigator.hardwareConcurrency) || 2));
    ort.env.wasm.simd = true;
    if (config.wasmBase) ort.env.wasm.wasmPaths = config.wasmBase;
    ort.env.wasm.proxy = false;
  }

  async function load() {
    if (session) return session;
    if (!sessionPromise) {
      sessionPromise = (async () => {
        const modelUrl = route('sensevoice-model');
        if (!modelUrl) throw new Error('The speech model is not available. Run the model setup step.');
        const response = await fetch(modelUrl);
        if (!response.ok) throw new Error('Could not load the speech model (' + response.status + ').');
        const bytes = new Uint8Array(await response.arrayBuffer());
        const created = await ort.InferenceSession.create(bytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
          intraOpNumThreads: ort.env.wasm.numThreads,
        });
        session = created;
        return created;
      })().catch((error) => {
        sessionPromise = null;
        throw error;
      });
    }
    return sessionPromise;
  }

  function warned() {
    return typeof config.onWarning === 'function' ? config.onWarning : () => {};
  }

  function featureInputs(samples, language) {
    const base = computeFeatures(samples);
    const fixed = applyLfr(base.feats, base.frames, LFR_WINDOW, LFR_SHIFT);
    const feats = config.cmvn ? applyCmvn(fixed.feats, config.cmvn) : fixed.feats;
    const frames = fixed.frames;
    const speech = new ort.Tensor('float32', feats, [1, frames, 80 * LFR_WINDOW]);
    const lengths = new ort.Tensor('int32', new Int32Array([frames]), [1]);
    const textNorm = new ort.Tensor('int32', new Int32Array([config.textNorm == null ? 15 : config.textNorm]), [1]);
    const languageTensor = new ort.Tensor('int32', new Int32Array([langId(language)]), [1]);
    return { speech, lengths, textNorm, language: languageTensor };
  }

  function mapInputs(model, tensors) {
    const inputs = {};
    const mapping = mapSenseVoiceInputs(model.inputNames);
    for (const key of Object.keys(mapping)) {
      const name = mapping[key];
      if (tensors[key] && !inputs[name]) inputs[name] = tensors[key];
    }
    const missing = (model.inputNames || []).filter((name) => !inputs[name]);
    if (missing.length) warned()('Speech model inputs were not all mapped (' + missing.join(', ') + ').');
    return inputs;
  }

  /** Soft-voice adaptive normalization for quiet microphone input. */
  function boostSoftAudio(samples) {
    if (!samples || !samples.length) return samples;
    let mean = 0;
    for (let i = 0; i < samples.length; i += 1) mean += samples[i];
    mean /= samples.length;
    const out = new Float32Array(samples.length);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = Math.max(-1, Math.min(1, samples[i] - mean));
      out[i] = v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      sumSq += v * v;
    }
    if (peak < 0.00008) return out;
    const rms = Math.sqrt(sumSq / samples.length);
    const gain = rms > 0.0001 && rms < 0.11 ? Math.min(12, 0.11 / rms) : (peak < 0.5 ? Math.min(12, 0.78 / peak) : 1);
    if (gain <= 1.05) return out;
    for (let i = 0; i < out.length; i += 1) {
      const s = out[i] * gain;
      out[i] = (s > 0.85 || s < -0.85) ? Math.tanh(s) : s;
    }
    return out;
  }

  /** Transcribe float samples at 16 kHz. */
  async function transcribeSamples(samples, language) {
    const model = await load();
    const hint = language || config.language || 'auto';
    const tensors = featureInputs(boostSoftAudio(samples), hint);
    const output = await model.run(mapInputs(model, tensors));
    const tokenName = Object.keys(output)[0];
    if (!tokenName) return { text: '', language: '', emotion: '', event: '' };
    const logits = output[tokenName];
    const [n, time, vocab] = logits.dims;
    const ids = greedy(logits.data, n, time, vocab);
    // SenseVoice prefixes 4 meta tokens: language, emotion, event, text-norm.
    const meta = ids.slice(0, 4).map((id) => (config.tokens ? config.tokens[id] || '' : ''));
    return {
      text: detokenize(ids.slice(4), config.tokens || null),
      language: stripTag(meta[0]),
      emotion: stripTag(meta[1]),
      event: stripTag(meta[2]),
    };
  }

  return {
    load,
    transcribe: transcribeSamples,
    transcribeWav: async (bytes, language) => {
      const { samples, sampleRate } = decodeWav(bytes);
      return transcribeSamples(sampleRate === TARGET_RATE ? samples : resample(samples, sampleRate, TARGET_RATE), language);
    },
    dispose: () => {
      sessionPromise = null;
      session = null;
    },
    get ready() { return Boolean(session); },
    warned,
  };
}

/** SenseVoice frontend: LFR window 7, shift 6 (FunASR `lfr_m`/`lfr_n`). */
const LFR_WINDOW = 7;
const LFR_SHIFT = 6;
const FEATURE_DIM = 80;

/**
 * Stack `window` consecutive 80-bin frames, hopping `shift` frames.
 * SenseVoice conjoins without averaging (sherpa-onnx ApplyLFR copies).
 */
function applyLfr(feats, frames, window = LFR_WINDOW, shift = LFR_SHIFT) {
  const outFrames = Math.max(0, Math.floor((frames - window) / shift) + 1);
  const outDim = FEATURE_DIM * window;
  const out = new Float32Array(Math.max(1, outFrames) * outDim);
  for (let index = 0; index < outFrames; index += 1) {
    const start = index * shift * FEATURE_DIM;
    out.set(feats.subarray(start, start + outDim), index * outDim);
  }
  return { feats: out, frames: Math.max(1, outFrames) };
}

/** Parse FunASR's `am.mvn` into `{ negMean, invStdDev }` (each 560 wide). */
function parseCmvn(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.includes('<LearnRateCoef>')) continue;
    const parts = line.trim().split(/\s+/);
    const values = parts.slice(3, parts.length - 1).map(Number).filter((n) => Number.isFinite(n));
    if (values.length) rows.push(Float32Array.from(values));
  }
  if (rows.length < 2) return null;
  return { negMean: rows[0], invStdDev: rows[1] };
}

/** `(x + neg_mean) * inv_stddev`, broadcast over each frame. */
function applyCmvn(feats, cmvn) {
  const dim = cmvn.negMean.length;
  const out = new Float32Array(feats.length);
  for (let index = 0; index < feats.length; index += 1) {
    const d = index % dim;
    out[index] = (feats[index] + cmvn.negMean[d]) * cmvn.invStdDev[d];
  }
  return out;
}

/** CTC greedy decode with blank = 0 and repeated-token collapse. */
function greedy(data, n, time, vocab) {
  const ids = [];
  let previous = -1;
  for (let batch = 0; batch < n; batch += 1) {
    for (let t = 0; t < time; t += 1) {
      const base = (batch * time + t) * vocab;
      let best = 0;
      let bestValue = -Infinity;
      for (let v = 0; v < vocab; v += 1) {
        const value = data[base + v];
        if (value > bestValue) { bestValue = value; best = v; }
      }
      if (best !== 0 && best !== previous) ids.push(best);
      previous = best;
    }
  }
  return ids;
}

function stripTag(value) {
  return String(value || '').replace(/^\|/, '').replace(/\|$/, '');
}

/**
 * Verified graph signature of `model.int8.onnx` (from the DSH cache):
 *
 *   x         float32 [N, T, 560]   LFR 7 x 80 fbank, CMVN normalised
 *   x_length  int32   [N]
 *   language  int32   [N]           0 auto, 3 zh, 4 en, 7 yue, 11 ja, 6 ko
 *   text_norm int32   [N]           15 with-itn, 14 without-itn
 *   logits    float32 [N, T', 25055]
 *
 * Names come from the export script and are matched exactly first, then with
 * the heuristics below so a re-export that renames them still works.
 */
function mapSenseVoiceInputs(names) {
  const list = Array.from(names || []);
  const exact = {
    speech: list.includes('x') ? 'x' : undefined,
    lengths: list.includes('x_length') ? 'x_length' : undefined,
    textNorm: list.includes('text_norm') ? 'text_norm' : undefined,
    language: list.includes('language') ? 'language' : undefined,
  };
  const pick = (patterns) => {
    for (const pattern of patterns) {
      const found = list.find((name) => pattern.test(name));
      if (found) return found;
    }
    return undefined;
  };
  const map = {};
  const speech = exact.speech || pick([/^(feats|features|speech|input)$/i, /feat|speech/i]);
  const lengths = exact.lengths || pick([/^(lengths?|x_len)$/i, /length/i]);
  const textNorm = exact.textNorm || pick([/text_?norm/i]);
  const language = exact.language || pick([/^lang(uage)?(_?id)?$/i, /lang/i]);
  if (speech) map.speech = speech;
  if (lengths) map.lengths = lengths;
  if (textNorm) map.textNorm = textNorm;
  if (language) map.language = language;
  return map;
}

const LANGUAGE_IDS = { auto: 0, zh: 3, en: 4, yue: 7, ja: 11, ko: 6 };

/** SenseVoice language id used by the `language` input. */
function langId(language) {
  return LANGUAGE_IDS[language] || 0;
}

/** Kaldi fbank, 80 mel bins, dither 0. Matching the ONNX export's frontend. */
function computeFeatures(samples, options = {}) {
  const sampleRate = options.sampleRate || TARGET_RATE;
  const nMel = options.nMel || 80;
  const frameLength = Math.floor(0.025 * sampleRate);
  const frameShift = Math.floor(0.01 * sampleRate);
  const fftSize = nextPow2(frameLength);
  const window = hamming(frameLength);
  const melFilters = melBank(nMel, fftSize, sampleRate, options.oddBins);
  const numFrames = Math.max(1, Math.floor((samples.length - frameLength) / frameShift) + 1);
  const feats = new Float32Array(numFrames * nMel);
  const frame = new Float32Array(fftSize);
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const power = new Float32Array(fftSize / 2 + 1);
  // Kaldi's `normalize_samples=0` model expects samples on the 0..32767 scale.
  const scale = options.scale == null ? 32768 : options.scale;
  const preEmphasis = options.preEmphasis == null ? 0.97 : options.preEmphasis;
  const removeDc = options.removeDc !== false;
  const frame1 = new Float32Array(frameLength);
  for (let index = 0; index < numFrames; index += 1) {
    const start = index * frameShift;
    let sum = 0;
    for (let sample = 0; sample < frameLength; sample += 1) {
      const value = (samples[start + sample] || 0) * scale;
      frame1[sample] = value;
      sum += value;
    }
    // ProcessWindow(): dither (0) -> remove DC -> pre-emphasis -> window.
    const mean = removeDc ? sum / frameLength : 0;
    for (let sample = 0; sample < frameLength; sample += 1) frame1[sample] -= mean;
    for (let sample = frameLength - 1; sample > 0; sample -= 1) {
      frame1[sample] -= preEmphasis * frame1[sample - 1];
    }
    frame1[0] -= preEmphasis * frame1[0];
    frame.fill(0);
    for (let sample = 0; sample < frameLength; sample += 1) {
      frame[sample] = frame1[sample] * window[sample];
    }
    fft(real, imag, frame);
    for (let bin = 0; bin < power.length; bin += 1) {
      power[bin] = real[bin] * real[bin] + imag[bin] * imag[bin];
    }
    for (let mel = 0; mel < nMel; mel += 1) {
      let energy = 0;
      const filter = melFilters[mel];
      for (let bin = filter.from; bin < filter.to; bin += 1) {
        const weight = filter.weights[bin - filter.from];
        if (weight !== 0) energy += power[bin] * weight;
      }
      feats[index * nMel + mel] = Math.log(Math.max(energy, Number.MIN_VALUE));
    }
  }
  return { feats, frames: numFrames };
}

function nextPow2(value) {
  let size = 1;
  while (size < value) size <<= 1;
  return size;
}

function hamming(length) {
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    out[index] = 0.54 - 0.46 * Math.cos((2 * Math.PI * index) / (length - 1));
  }
  return out;
}

/**
 * Triangular mel filters.
 *
 * Kaldi aligns the filters on its padded, reversed power spectrum:
 * `numBins = fftSize / 2` and bin `b` reads the spectrum index
 * `(b & 1) ? b : fftSize - b`. `oddBins` selects that layout; otherwise bins
 * map straight onto the positive-frequency spectrum (still skipping DC).
 */
function melBank(nMel, fftSize, sampleRate, oddBins) {
  const bins = fftSize / 2;
  for (let mel = 0; mel < nMel; mel += 1) void mel;
  const nyquist = sampleRate / 2;
  const melMax = 2595 * Math.log10(1 + nyquist / 700);
  const points = new Float64Array(nMel + 2);
  for (let index = 0; index < points.length; index += 1) {
    const melValue = (melMax * index) / (nMel + 1);
    const frequency = 700 * (Math.pow(10, melValue / 2595) - 1);
    points[index] = frequency / sampleRate;
  }
  const bank = [];
  for (let mel = 0; mel < nMel; mel += 1) {
    const left = points[mel];
    const center = points[mel + 1];
    const right = points[mel + 2];
    const weights = new Float32Array(bins);
    let first = -1;
    let last = -1;
    for (let b = 0; b < bins; b += 1) {
      let index;
      if (oddBins) {
        const half = bins / 2;
        index = b <= half ? 2 * b : 2 * (bins - b);
      } else {
        index = b;
      }
      const frequency = index / fftSize;
      let weight = 0;
      if (frequency > left && frequency < right) {
        weight = frequency <= center
          ? (frequency - left) / (center - left)
          : (right - frequency) / (right - center);
      }
      weights[b] = weight;
      if (weight > 0) {
        if (first < 0) first = b;
        last = b + 1;
      }
    }
    if (first < 0) {
      first = 0;
      last = 0;
    }
    bank.push({ from: first, to: last, weights });
  }
  return bank;
}

function fft(real, imag, input) {
  const n = input.length;
  for (let index = 0; index < n; index += 1) {
    real[index] = input[index];
    imag[index] = 0;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let offset = 0; offset < half; offset += 1) {
        const angle = -step * offset;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const i = start + offset;
        const j = i + half;
        const tr = real[j] * cos - imag[j] * sin;
        const ti = real[j] * sin + imag[j] * cos;
        real[j] = real[i] - tr;
        imag[j] = imag[i] - ti;
        real[i] += tr;
        imag[i] += ti;
      }
    }
  }
}

/** SenseVoice token vocabulary -> text. */
function detokenize(ids, tokens) {
  let text = '';
  for (const id of ids) {
    const piece = tokens && tokens[id] != null ? tokens[id] : '';
    if (!piece) continue;
    if (piece.startsWith('<|') || piece.startsWith('<')) continue;
    text += piece.replace(/^▁/, ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** Parse a sherpa tokens.txt into the table `detokenize` needs. */
function parseTokens(text) {
  const table = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue;
    const split = line.lastIndexOf(' ');
    if (split <= 0) continue;
    const token = line.slice(0, split);
    const id = Number(line.slice(split + 1));
    if (Number.isFinite(id)) table[id] = token.replace(/▁/g, ' ');
  }
  return table;
}

/* ---- packages/core/src/segmenter.mjs ---- */
/**
 * Turns a growing mic buffer into utterances.
 *
 * Two strategies share one surface:
 * - `segmenter` (default): energy-based. Words are recognised per phrase, so
 *   text appears while you speak and stops when you stop. No VAD model needed.
 * - `single`: one take for the whole session, recognised on Stop. Lowest CPU,
 *   best for long dictation, but nothing appears until you finish.
 *
 * Both only ever *read* the recorder buffer, which keeps capture independent
 * of recognition speed. A slow recognizer cannot drop microphone audio.
 */

const DEFAULT_TUNING = {
  /** RMS above which a block counts as speech. */
  levelThreshold: 0.012,
  /** Seconds of silence that close an utterance. */
  silenceSeconds: 0.55,
  /** Utterances shorter than this are discarded as noise. */
  minSeconds: 0.35,
  /** Hard cap on one utterance; longer speech is split. */
  maxSeconds: 18,
  /** Audio kept before the first voiced block, so onsets are not clipped. */
  preRollSeconds: 0.35,
  /** Trailing silence kept on a closed utterance (helps the recognizer). */
  tailSeconds: 0.2,
};

/**
 * Observable cursor over a recorder's consumed samples.
 * The segmenter reads `pending()` and advances `consumed` by committed length.
 */
class Segmenter {
  /** @param {object} [options] */
  constructor(options = {}) {
    this.tuning = { ...DEFAULT_TUNING, ...options.tuning };
    this.mode = options.mode === 'single' ? 'single' : 'segmenter';
    this._rate = options.rate || TARGET_RATE;
    this.reset();
  }

  /** Sample rate of the buffer passed to `observe`. */
  get rate() {
    return this._rate || TARGET_RATE;
  }

  set rate(value) {
    if (value > 0) this._rate = value;
  }

  reset() {
    this.snap = new Float32Array(0);
    this.cursor = 0;
    this.voicedAt = -1;
    this.lastVoiceEnd = -1;
    this.preRoll = -1;
    this.speechStarted = false;
    this.units = 0;
  }

  /** @param {Float32Array} snapshot full buffer captured since the last reset */
  observe(snapshot, rate) {
    this.snap = snapshot;
    if (rate > 0) this._rate = rate;
  }

  /** Index (in samples) just past the audio already turned into utterances. */
  get committed() {
    return this.cursor;
  }

  /** @returns {{samples: Float32Array, voiced: boolean, trailing: boolean} | null} */
  poll() {
    if (this.mode === 'single') return null;
    const { tuning } = this;
    const rate = this.rate;
    const snap = this.snap;
    const pending = snap.length - this.cursor;
    if (pending <= 0) return null;
    const pendingSeconds = pending / rate;

    // Walk the pending region in 20 ms windows for a cheap voiced/quiet split.
    const window = rate * 0.02;
    let voicedBlocks = 0;
    let total = 0;
    let lastVoice = -1;
    for (let offset = this.cursor; offset + window <= snap.length; offset += window) {
      let sum = 0;
      const end = Math.min(snap.length, offset + window);
      for (let index = offset; index < end; index += 1) sum += snap[index] * snap[index];
      const level = Math.sqrt(sum / Math.max(1, end - offset));
      total += 1;
      if (level > tuning.levelThreshold) {
        voicedBlocks += 1;
        lastVoice = end;
      }
    }
    if (total === 0) return null;

    if (lastVoice >= 0) {
      if (this.voicedAt < 0) {
        this.voicedAt = this.cursor;
        this.speechStarted = true;
        this.preRoll = Math.max(this.cursor, this.cursor - Math.floor(tuning.preRollSeconds * rate));
      }
      this.lastVoiceEnd = lastVoice;
    }

    const voiced = voicedBlocks > 0;
    const hasSpeech = this.voicedAt >= 0;

    if (!hasSpeech) {
      // Nothing said yet: drop the pending tail, keep the window small.
      if (pendingSeconds > 2) this.cursor = snap.length;
      return null;
    }

    const sinceVoice = lastVoice >= 0 ? (snap.length - lastVoice) / rate : Infinity;
    const utteranceSeconds = (snap.length - this.preRoll) / rate;
    const closed = !voiced && sinceVoice >= tuning.silenceSeconds;
    const overlong = utteranceSeconds >= tuning.maxSeconds;
    if (!closed && !overlong) return null;

    const start = this.preRoll >= 0 ? this.preRoll : this.voicedAt;
    const end = Math.min(snap.length, (this.lastVoiceEnd >= 0 ? this.lastVoiceEnd : snap.length) + Math.floor(tuning.tailSeconds * rate));
    const samples = start < end ? snap.slice(start, end) : new Float32Array(0);
    const seconds = samples.length / rate;
    const trailing = !closed;

    this.cursor = overlong ? end : snap.length;
    this.voicedAt = overlong ? end : -1;
    this.lastVoiceEnd = overlong ? -1 : this.lastVoiceEnd;
    this.preRoll = overlong ? end : -1;
    this.speechStarted = overlong;

    if (seconds < tuning.minSeconds) return null;
    this.units += 1;
    return { samples, voiced: true, trailing };
  }

  /** Take everything left on Stop, even if the speaker never paused. */
  flush() {
    if (this.mode === 'single') {
      const samples = this.snap;
      this.reset();
      return samples.length ? { samples, voiced: true, trailing: false } : null;
    }
    const snap = this.snap;
    if (this.voicedAt < 0 || this.lastVoiceEnd < 0) {
      this.reset();
      return null;
    }
    const rate = this.rate;
    const start = this.preRoll >= 0 ? this.preRoll : this.voicedAt;
    const end = Math.min(snap.length, this.lastVoiceEnd + Math.floor(this.tuning.tailSeconds * rate));
    const samples = start < end ? snap.slice(start, end) : new Float32Array(0);
    this.reset();
    if (samples.length / rate < this.tuning.minSeconds) return null;
    return { samples, voiced: true, trailing: false };
  }
}

/* ---- packages/core/src/recorder.mjs ---- */
/**
 * Microphone capture that survives window focus changes and background tabs.
 *
 * Design notes (the parts that make tab switching work):
 *
 * 1. The AudioContext is created BEFORE `getUserMedia`, so the `resume()`
 *    Chrome requires can happen inside the click's user activation. A context
 *    created later, while the tab is hidden, stays suspended and captures
 *    nothing.
 * 2. Capture is driven by an AudioWorklet when available (a real-time audio
 *    thread) instead of ScriptProcessorNode, which is main-thread bound and
 *    drops buffers while the page is throttled.
 * 3. Nothing here listens to `visibilitychange`, `blur`, or `pagehide`. Those
 *    events fire whenever the user alt-tabs to another app; treating them as a
 *    stop signal was the original bug. Only `pause`/`pageshow` are observed,
 *    because a paused whole-process tab pauses the audio clock and would
 *    otherwise leave a truncated take.
 * 4. If the process was away for a while, `interrupted` is raised so the host
 *    can stop capturing instead of producing a silent, 0-byte segment.
 */

const WORKLET_SOURCE = `
class VoiceStackTaps extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const source = channels[0];
    const copy = new Float32Array(source.length);
    copy.set(source);
    this.port.postMessage(copy, [copy.buffer]);
    return true;
  }
}
registerProcessor('voice-stack-taps', VoiceStackTaps);
`;

/** Raised for capture failures that have a user-facing explanation. */
class CaptureError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.name = 'CaptureError';
    this.kind = kind;
  }
}

function describeCaptureError(error) {
  const name = (error && error.name) || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new CaptureError('permission', 'Microphone access was denied. Allow it for this app, then try again.');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new CaptureError('missing', 'No microphone was found. Connect one and try again.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new CaptureError('busy', 'The microphone is busy in another app. Close it and try again.');
  }
  if (name === 'OverconstrainedError') {
    return new CaptureError('missing', 'The selected microphone is unavailable. Pick another input.');
  }
  if (name === 'AbortError') return new CaptureError('aborted', 'Microphone start was interrupted. Try again.');
  return new CaptureError('unknown', (error && error.message) || 'Could not start the microphone.');
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * @typedef {object} RecorderOptions
 * @property {string} [deviceId] Exact device to open; empty follows the system default.
 * @property {string} [workletUrl] Override for the AudioWorklet module.
 * @property {number} [maxSeconds] Hard cap on retained audio (default 20 min).
 * @property {(event: {type: string, message?: string}) => void} [onEvent]
 */

class MicRecorder {
  /** @param {RecorderOptions} [options] */
  constructor(options = {}) {
    this.options = options;
    this.stream = null;
    this.context = null;
    this.source = null;
    this.node = null;
    this.analyser = null;
    this.levelBuffer = null;
    this.chunks = [];
    this.length = 0;
    this.rate = TARGET_RATE;
    this.level = 0;
    this.peak = 0;
    this.listening = false;
    this.mode = 'none';
    this.latest = null;
    this.disposed = false;
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
    this.maxSeconds = Number.isFinite(options.maxSeconds) ? options.maxSeconds : 20 * 60;
    this.startedAt = 0;
    this.pausedAt = 0;
    this.trackEnded = this.trackEnded.bind(this);
    this.onPause = this.onPause.bind(this);
    this.onResume = this.onResume.bind(this);
  }

  emit(event) {
    if (!this.onEvent) return;
    try { this.onEvent(event); } catch (error) { /* a listener must not break capture */ }
  }

  /** Create and resume the AudioContext while the click's user activation lasts. */
  async arm() {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new CaptureError('unsupported', 'This browser has no Web Audio support.');
    if (!this.context) {
      try {
        this.context = new AudioContextClass({ sampleRate: TARGET_RATE, latencyHint: 'interactive' });
      } catch (error) {
        this.context = new AudioContextClass();
      }
      this.rate = this.context.sampleRate || TARGET_RATE;
    }
    if (this.context.state !== 'running') {
      try { await this.context.resume(); } catch (error) { /* reported when the stream starts */ }
    }
    if (hasOwn(globalThis.navigator || {}, 'audioSession') || (globalThis.navigator && globalThis.navigator.audioSession)) {
      try { globalThis.navigator.audioSession.type = 'play-and-record'; } catch (error) { /* optional */ }
    }
  }

  /** Acquire the microphone and begin pushing samples. */
  async start() {
    if (this.listening) return;
    if (this.disposed) throw new CaptureError('disposed', 'This recorder was released.');
    const media = globalThis.navigator && globalThis.navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== 'function') {
      throw new CaptureError('unsupported', 'This browser cannot capture microphone audio.');
    }
    await this.arm();
    const audio = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    if (this.options.deviceId) audio.deviceId = { exact: this.options.deviceId };
    let stream;
    try {
      stream = await media.getUserMedia({ audio, video: false });
    } catch (error) {
      throw describeCaptureError(error);
    }
    if (this.disposed) {
      for (const track of stream.getTracks()) track.stop();
      throw new CaptureError('disposed', 'Recording was cancelled.');
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (track) track.addEventListener('ended', this.trackEnded, { once: true });

    if (!this.context || this.context.state === 'closed') await this.arm();
    if (this.context.state !== 'running') {
      try { await this.context.resume(); } catch (error) { /* keep going; clock may be paused */ }
    }
    this.rate = this.context.sampleRate || TARGET_RATE;
    this.source = this.context.createMediaStreamSource(stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.levelBuffer = new Float32Array(this.analyser.fftSize);
    this.source.connect(this.analyser);

    await this.attachTaps();
    this.chunks = [];
    this.length = 0;
    this.listening = true;
    this.startedAt = Date.now();
    this.registerLifecycle();
    this.emit({ type: 'started', deviceLabel: track ? track.label : '' });
  }

  async attachTaps() {
    const context = this.context;
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      this.mode = 'processor';
      const processor = context.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => {
        this.push(event.inputBuffer.getChannelData(0));
      };
      this.source.connect(processor);
      processor.connect(context.destination);
      this.node = processor;
      return;
    }
    try {
      if (!MicRecorder.workletReady || MicRecorder.workletReady.context !== context) {
        const url = this.options.workletUrl
          || URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
        await context.audioWorklet.addModule(url);
        MicRecorder.workletReady = { context };
      }
    } catch (error) {
      this.mode = 'processor';
      const processor = context.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => this.push(event.inputBuffer.getChannelData(0));
      this.source.connect(processor);
      processor.connect(context.destination);
      this.node = processor;
      return;
    }
    const worklet = new AudioWorkletNode(context, 'voice-stack-taps', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    });
    worklet.port.onmessage = (event) => this.push(event.data);
    this.source.connect(worklet);
    // A muted sink keeps the graph pulled without echoing the microphone.
    const mute = context.createGain();
    mute.gain.value = 0;
    worklet.connect(mute);
    mute.connect(context.destination);
    this.mute = mute;
    this.node = worklet;
    this.mode = 'worklet';
  }

  /** @param {Float32Array} block */
  push(block) {
    if (!this.listening || !block || block.length === 0) return;
    this.chunks.push(new Float32Array(block));
    this.length += block.length;
    const limit = Math.floor(this.rate * this.maxSeconds);
    if (this.length > limit * 1.25) {
      const merged = trimLeading(concat(this.chunks), limit);
      this.chunks = [merged];
      this.length = merged.length;
    }
  }

  registerLifecycle() {
    if (this.lifecycleBound || typeof document === 'undefined') return;
    this.lifecycleBound = true;
    document.addEventListener('visibilitychange', this.onResume, true);
    document.addEventListener('pause', this.onPause, true);
    document.addEventListener('resume', this.onResume, true);
    if (globalThis.addEventListener) globalThis.addEventListener('pageshow', this.onResume, true);
  }

  unregisterLifecycle() {
    if (!this.lifecycleBound || typeof document === 'undefined') return;
    this.lifecycleBound = false;
    document.removeEventListener('visibilitychange', this.onResume, true);
    document.removeEventListener('pause', this.onPause, true);
    document.removeEventListener('resume', this.onResume, true);
    if (globalThis.removeEventListener) globalThis.removeEventListener('pageshow', this.onResume, true);
  }

  onPause() {
    this.pausedAt = Date.now();
  }

  onResume() {
    if (!this.listening) return;
    if (document.visibilityState === 'hidden' && !this.pausedAt) return;
    const away = this.pausedAt ? Date.now() - this.pausedAt : 0;
    this.pausedAt = 0;
    if (away > 1500) {
      this.emit({ type: 'interrupted', awayMs: away });
    }
  }

  trackEnded() {
    if (!this.listening) return;
    this.emit({ type: 'ended' });
  }

  /** Read a fresh RMS level (call on a timer; cheap). */
  readLevel() {
    if (!this.analyser || !this.levelBuffer) return 0;
    try {
      this.analyser.getFloatTimeDomainData(this.levelBuffer);
    } catch (error) {
      return this.level;
    }
    const value = rms(this.levelBuffer);
    this.level = value;
    if (value > this.peak) this.peak = value;
    return value;
  }

  /** Seconds of audio captured so far. */
  duration() {
    return this.length / this.rate;
  }

  /** Longest continuous recording time without an interruption, in seconds. */
  uptime() {
    return this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0;
  }

  /** All samples captured so far, without consuming them. */
  snapshot() {
    return concat(this.chunks);
  }

  /** Consume buffered samples (used when a take is finalized). */
  take() {
    const samples = concat(this.chunks);
    this.chunks = [];
    this.length = 0;
    return samples;
  }

  /** Pause capture (used while a take is being transcribed, if requested). */
  pause() {
    this.listening = false;
  }

  resume() {
    if (this.disposed || this.stream == null) return;
    this.listening = true;
  }

  async stop() {
    const samples = this.take();
    const rate = this.rate;
    await this.dispose();
    return { samples, rate };
  }

  async dispose() {
    this.listening = false;
    this.disposed = true;
    this.unregisterLifecycle();
    const node = this.node;
    this.node = null;
    if (node) {
      try { if (node.port) node.port.onmessage = null; } catch (error) { /* ignore */ }
      try { if ('onaudioprocess' in node) node.onaudioprocess = null; } catch (error) { /* ignore */ }
      try { node.disconnect(); } catch (error) { /* ignore */ }
    }
    if (this.mute) {
      try { this.mute.disconnect(); } catch (error) { /* ignore */ }
      this.mute = null;
    }
    if (this.source) {
      try { this.source.disconnect(); } catch (error) { /* ignore */ }
      this.source = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.removeEventListener('ended', this.trackEnded); } catch (error) { /* ignore */ }
        try { track.stop(); } catch (error) { /* ignore */ }
      }
      this.stream = null;
    }
    this.analyser = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') {
      try { await context.close(); } catch (error) { /* already closing */ }
    }
  }
}

MicRecorder.workletReady = null;

/** List microphones the user has granted access to. */
async function listMicrophones() {
  const media = globalThis.navigator && globalThis.navigator.mediaDevices;
  if (!media || typeof media.enumerateDevices !== 'function') return [];
  try {
    const devices = await media.enumerateDevices();
    return devices
      .filter((device) => device.kind === 'audioinput')
      .map((device, index) => ({
        id: device.deviceId,
        label: device.label || 'Microphone ' + (index + 1),
        groupId: device.groupId || '',
      }));
  } catch (error) {
    return [];
  }
}

/* ---- packages/core/src/dictation-session.mjs ---- */
/**
 * One dictation session for browser hosts: microphone, segmentation, and
 * sequential utterance recognition.
 *
 * Guarantees the host relies on:
 * - `onUnit` fires with new text while the user speaks, in order.
 * - Recognition never blocks capture: audio is read from an append-only buffer.
 * - Nothing is inserted anywhere by this class; the host owns the caret.
 * - Background tabs keep recording; only a paused whole-process tab raises
 *   `interrupted`, and the host decides what to do.
 */



/**
 * @typedef {object} SessionOptions
 * @property {(text: string) => Promise<string>|string} transcribe recognises one utterance (16 kHz float samples)
 * @property {(text: string, event: object) => void} [onUnit] new text, in order
 * @property {(event: object) => void} [onStatus] phase / level / error updates
 * @property {'segmenter'|'single'} [mode]
 * @property {string} [deviceId]
 * @property {string} [language]
 * @property {object} [tuning]
 */
class DictationSession {
  /** @param {SessionOptions} options */
  constructor(options) {
    this.options = options;
    this.recorder = new MicRecorder({ deviceId: options.deviceId, onEvent: (event) => this.onRecorderEvent(event) });
    this.segmenter = new Segmenter({ mode: options.mode, tuning: options.tuning });
    this.queue = Promise.resolve();
    this.pending = 0;
    this.phase = 'idle';
    this.text = '';
    this.error = '';
    this.level = 0;
    this.peak = 0;
    this.startedAt = 0;
    this.levelTimer = null;
    this.pumpTimer = null;
    this.stopped = false;
  }

  emit(event) {
    if (typeof this.options.onStatus === 'function') {
      try { this.options.onStatus(event); } catch (error) { /* host error must not break capture */ }
    }
  }

  setPhase(phase, extra) {
    this.phase = phase;
    this.emit({ type: 'phase', phase, ...extra });
  }

  /** Start capture. Returns false when the microphone could not be opened. */
  async start() {
    if (this.phase !== 'idle') return false;
    this.setPhase('requesting');
    try {
      await this.recorder.start();
    } catch (error) {
      const failure = error && error.kind ? error : describeCaptureError(error);
      this.error = failure.message;
      this.setPhase('error', { message: this.error });
      return false;
    }
    this.startedAt = Date.now();
    this.setPhase('listening');
    this.levelTimer = setInterval(() => {
      this.level = this.recorder.readLevel();
      if (this.level > this.peak) this.peak = this.level;
      this.emit({ type: 'level', level: this.level, duration: this.recorder.uptime() });
    }, 80);
    this.pumpTimer = setInterval(() => this.pump(), 180);
    return true;
  }

  onRecorderEvent(event) {
    if (event.type === 'interrupted') {
      // The tab was paused by the browser (not by the user switching apps).
      // Stop cleanly rather than emit a truncated take.
      this.emit({ type: 'interrupted', awayMs: event.awayMs });
      if (this.phase === 'listening') void this.stop({ reason: 'interrupted' });
      return;
    }
    if (event.type === 'ended' && this.phase === 'listening') {
      this.error = 'The microphone was disconnected.';
      void this.stop({ reason: 'ended' });
    }
  }

  /** Move finished utterances into the recognition queue. */
  pump() {
    if (this.stopped) return;
    this.segmenter.observe(this.recorder.snapshot(), this.recorder.rate);
    let unit = this.segmenter.poll();
    while (unit) {
      this.enqueue(unit.samples);
      unit = this.segmenter.poll();
    }
  }

  enqueue(samples) {
    // 0.05 s at the recorder's rate is well below any meaningful phrase.
    const rate = this.recorder.rate || 16000;
    if (!samples || samples.length < rate * 0.05) return;
    this.pending += 1;
    this.emit({ type: 'pending', pending: this.pending });
    const run = this.queue.then(async () => {
      const text = tidyTranscript(await this.options.transcribe(samples, this.options.language));
      if (!text) return;
      this.text = this.text ? this.text + ' ' + text : text;
      if (typeof this.options.onUnit === 'function') this.options.onUnit(text, { text: this.text });
    }).catch((error) => {
      this.emit({ type: 'recognition-error', message: error && error.message ? error.message : String(error) });
    }).finally(() => {
      this.pending -= 1;
      this.emit({ type: 'pending', pending: this.pending });
    });
    this.queue = run;
  }

  /**
   * Stop capture and resolve once every queued utterance has been recognised.
   * @returns {Promise<{text: string, seconds: number, error: string}>}
   */
  async stop() {
    if (this.stopped) return { text: this.text, seconds: 0, error: this.error };
    this.stopped = true;
    this.setPhase('finishing');
    if (this.levelTimer) clearInterval(this.levelTimer);
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    this.levelTimer = null;
    this.pumpTimer = null;
    this.segmenter.observe(this.recorder.snapshot(), this.recorder.rate);
    const rest = this.segmenter.flush();
    if (rest && rest.samples && rest.samples.length) this.enqueue(rest.samples);
    const seconds = this.recorder.uptime();
    await this.recorder.dispose();
    await this.queue;
    this.level = 0;
    this.setPhase('done', { text: this.text, error: this.error });
    return { text: this.text, seconds, error: this.error, peak: this.peak };
  }

  /** Stop and forget everything captured so far. */
  async cancel() {
    this.stopped = true;
    if (this.levelTimer) clearInterval(this.levelTimer);
    if (this.pumpTimer) clearInterval(this.pumpTimer);
    this.levelTimer = null;
    this.pumpTimer = null;
    await this.recorder.dispose();
    this.text = '';
    this.setPhase('idle');
  }

  /** Seconds captured so far (for the capsule clock). */
  get seconds() {
    return this.recorder.uptime();
  }
}

/* ---- packages/core/src/host-engine.mjs ---- */
/**
 * Host-side speech recognition that never downloads anything.
 *
 * The model bytes come from the cache DSH already prepared
 * (`~/.dsh/speech-to-text/sensevoice/models`), so starting dictation cannot
 * raise an install or "prepare" dialog. Recognition runs on the machine that
 * hosts this process and is serialized: one utterance at a time, newest wins
 * for the queue.
 *
 * `sherpa-onnx-node` is loaded lazily and resolved from `packages` (an array of
 * search roots) so the same module works inside the DSH asar and inside the
 * desktop app's own node_modules.
 */




import path from 'node:path';

/** Languages SenseVoice accepts as a hint; `auto` also detects. */
const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'];

/**
 * Pinned recognition assets. The digest of every file is checked before use so
 * a truncated download or a swapped file is rejected instead of mis-decoded.
 */
const MODEL_ASSETS = {
  model: {
    file: 'model.int8.onnx',
    bytes: 239233841,
    sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
  },
  tokens: {
    file: 'tokens.txt',
    bytes: 315894,
    sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
  },
  vad: {
    file: 'silero_vad.onnx',
    bytes: 1807522,
    sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
  },
};

const MAX_AUDIO_SECONDS = 120;

/** Raised for malformed audio; never leaves partial work behind. */
class AudioError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AudioError';
  }
}

/**
 * Decode a canonical 16 kHz mono PCM16 WAV, rejecting inconsistent headers.
 * Mirrors DSH's own validator so the same audio is accepted everywhere.
 * @param {Uint8Array} bytes
 * @returns {{ samples: Float32Array, seconds: number }}
 */
function decodeWav(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < 46
    || data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE'
    || data.toString('ascii', 12, 16) !== 'fmt '
    || data.readUInt32LE(16) !== 16
    || data.readUInt16LE(20) !== 1
    || data.readUInt16LE(22) !== 1
    || data.readUInt32LE(24) !== 16000
    || data.readUInt32LE(28) !== 32000
    || data.readUInt16LE(32) !== 2
    || data.readUInt16LE(34) !== 16
    || data.toString('ascii', 36, 40) !== 'data'
    || data.readUInt32LE(4) !== data.length - 8
    || data.readUInt32LE(40) !== data.length - 44
    || (data.length - 44) % 2 !== 0) {
    throw new AudioError('Audio must be a canonical 16 kHz mono PCM16 WAV recording');
  }
  const seconds = (data.length - 44) / 32000;
  if (seconds > MAX_AUDIO_SECONDS) throw new AudioError('Audio exceeds ' + MAX_AUDIO_SECONDS + ' seconds');
  const samples = new Float32Array((data.length - 44) / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = data.readInt16LE(44 + index * 2) / 32768;
  }
  return { samples, seconds };
}

/** Default candidate roots for the DSH model cache. */
function defaultModelRoots(home) {  const roots = [];
  if (process.env.DSH_SPEECH_MODEL_DIR) roots.push(process.env.DSH_SPEECH_MODEL_DIR);
  const userHome = home || process.env.USERPROFILE || process.env.HOME || '';
  // DSH layout: <dataRoot>/models/sensevoice-onnx/{model,tokens} + <dataRoot>/models/silero/silero_vad.onnx
  if (userHome) roots.push(path.join(userHome, '.dsh', 'speech-to-text', 'sensevoice'));
  if (userHome) roots.push(path.join(userHome, '.dsh', 'speech-to-text', 'sensevoice', 'models'));
  roots.push(path.join(process.cwd(), 'models'));
  return roots;
}

/** Candidate on-disk shapes for the three assets inside one root. */
function assetLayouts(root) {
  return [
    {
      model: path.join(root, 'models', MODEL_ASSETS.model.file),
      tokens: path.join(root, 'models', MODEL_ASSETS.tokens.file),
      vad: path.join(root, 'models', MODEL_ASSETS.vad.file),
    },
    {
      model: path.join(root, 'models', 'sensevoice-onnx', MODEL_ASSETS.model.file),
      tokens: path.join(root, 'models', 'sensevoice-onnx', MODEL_ASSETS.tokens.file),
      vad: path.join(root, 'models', 'silero', MODEL_ASSETS.vad.file),
    },
    {
      model: path.join(root, MODEL_ASSETS.model.file),
      tokens: path.join(root, MODEL_ASSETS.tokens.file),
      vad: path.join(root, MODEL_ASSETS.vad.file),
    },
    {
      model: path.join(root, 'sensevoice-onnx', MODEL_ASSETS.model.file),
      tokens: path.join(root, 'sensevoice-onnx', MODEL_ASSETS.tokens.file),
      vad: path.join(root, 'silero', MODEL_ASSETS.vad.file),
    },
  ];
}

async function digestOf(filePath) {
  const hash = createHash('sha256');
  hash.update(await readFile(filePath));
  return hash.digest('hex');
}

/**
 * Resolve an explicit model directory, accepting either a flat directory that
 * holds all three files or the DSH root that holds `models/…` beneath it.
 */
function resolveAssetFiles(dir) {
  for (const layout of assetLayouts(dir)) {
    if (existsSync(layout.model) && existsSync(layout.tokens) && existsSync(layout.vad)) return layout;
  }
  return null;
}

/**
 * Inspect a candidate directory without trusting it.
 * @returns {Promise<{ok: boolean, dir: string, reason?: string, files?: object}>}
 */
async function inspectModelDirectory(dir, options = {}) {
  if (!dir || !existsSync(dir)) return { ok: false, dir: dir || '', reason: 'missing' };
  const files = resolveAssetFiles(dir);
  if (!files) {
    const flat = assetLayouts(dir).pop();
    const missing = ['model', 'tokens', 'vad'].filter((key) => !existsSync(flat[key]));
    return { ok: false, dir, reason: 'missing-' + (missing[0] || 'assets') };
  }
  const sizeOfModel = statSync(files.model).size;
  if (sizeOfModel !== MODEL_ASSETS.model.bytes) return { ok: false, dir, reason: 'truncated-model' };
  if (options.verify === false) return { ok: true, dir, files };
  const modelDigest = await digestOf(files.model);
  if (modelDigest !== MODEL_ASSETS.model.sha256) return { ok: false, dir, reason: 'corrupt-model' };
  const tokensDigest = await digestOf(files.tokens);
  if (tokensDigest !== MODEL_ASSETS.tokens.sha256) return { ok: false, dir, reason: 'corrupt-tokens' };
  return { ok: true, dir, files };
}

/** Resolve the first usable model directory from the candidate roots. */
async function locateModels(roots, options) {
  const tried = [];
  for (const root of roots || []) {
    const result = await inspectModelDirectory(root, options);
    tried.push({ dir: root, ...result });
    if (result.ok) return result;
  }
  return { ok: false, dir: '', reason: tried.find((entry) => entry.reason && entry.reason !== 'missing')?.reason || 'missing', tried };
}

/** Load `sherpa-onnx-node`, trying each supplied root with local and bundled names. */
function requireSherpa(roots) {
  const errors = [];
  const candidates = [];
  for (const root of roots || []) {
    if (!root) continue;
    candidates.push(path.join(root, 'node_modules', 'sherpa-onnx-node'));
    candidates.push(path.join(root, 'sherpa-onnx-node'));
    candidates.push(path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', 'sherpa-onnx-node'));
  }
  candidates.push('sherpa-onnx-node');
  for (const candidate of candidates) {
    try {
      const requireFrom = createRequire(path.join(process.cwd(), 'noop.js'));
      if (candidate === 'sherpa-onnx-node') return requireFrom(candidate);
      if (!existsSync(candidate)) continue;
      return requireFrom(candidate);
    } catch (error) {
      errors.push(candidate + ': ' + error.message);
    }
  }
  throw new Error('The local recognizer runtime was not found. Tried: ' + errors.join(' | '));
}

/**
 * One serial recognizer over the cached SenseVoice model.
 *
 * @param {object} options
 * @param {string} options.dir model directory with model/tokens/vad
 * @param {string[]} [options.runtimeRoots] where to find sherpa-onnx-node
 * @param {number} [options.threads]
 * @param {string} [options.language]
 * @param {(event: object) => void} [options.onEvent]
 */
function createRecognizer(options) {
  const dir = options.dir;
  const resolved = resolveAssetFiles(dir);
  if (!resolved) throw new Error('Speech model files were not found in ' + dir);
  const files = resolved;
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  let sherpa = null;
  let recognizer = null;
  let queue = Promise.resolve();
  let pending = 0;
  let unusedSince = 0;
  let idleTimer = null;
  const idleMs = options.idleMs == null ? 10 * 60 * 1000 : options.idleMs;
  const maxPending = options.maxPending || 4;

  function ensure() {
    if (recognizer) {
      unusedSince = 0;
      return recognizer;
    }
    if (!sherpa) sherpa = requireSherpa(options.runtimeRoots);
    recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: {
          model: files.model,
          language: options.language || 'auto',
          useInverseTextNormalization: 1,
        },
        tokens: files.tokens,
        numThreads: Math.max(1, options.threads || 2),
        provider: 'cpu',
        debug: 0,
      },
    });
    onEvent({ type: 'loaded' });
    scheduleIdleSweep();
    return recognizer;
  }

  function scheduleIdleSweep() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (pending > 0 || !recognizer) return;
      const idleFor = unusedSince ? Date.now() - unusedSince : 0;
      if (idleFor >= idleMs) release();
      else scheduleIdleSweep();
    }, Math.max(1000, idleMs));
    if (idleTimer.unref) idleTimer.unref();
  }

  function release() {
    recognizer = null;
    sherpa = null;
    onEvent({ type: 'released' });
  }

  /**
   * Transcribe one WAV recording.
   * @param {Uint8Array} wav canonical 16 kHz mono PCM16 WAV
   * @param {string} [language]
   */
  function transcribe(wav, language) {
    if (pending >= maxPending) {
      return Promise.reject(new Error('Speech transcription queue is full'));
    }
    const { samples, seconds } = decodeWav(wav);
    pending += 1;
    const hint = language || options.language || 'auto';
    if (!LANGUAGES.includes(hint)) throw new AudioError('Unsupported language hint: ' + hint);
    const run = queue.then(async () => {
      const started = performance.now();
      const engine = ensure();
      const stream = engine.createStream();
      stream.acceptWaveform({ sampleRate: 16000, samples: Float32Array.from(samples) });
      engine.decode(stream);
      const result = engine.getResult(stream);
      const text = String(result && result.text ? result.text : '').trim();
      return {
        text,
        audioSeconds: seconds,
        inferenceSeconds: (performance.now() - started) / 1000,
        language: stripLanguage(result && result.lang),
      };
    });
    queue = run.then(() => {}, () => {});
    return run.finally(() => {
      pending -= 1;
      unusedSince = Date.now();
      scheduleIdleSweep();
    });
  }

  return {
    transcribe,
    /** Warm the model up so the first phrase is not slow. */
    warm: () => { try { ensure(); return true; } catch (error) { return false; } },
    dispose: () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      release();
    },
    get loaded() { return Boolean(recognizer); },
    get pending() { return pending; },
    files,
  };
}

function stripLanguage(value) {
  return String(value || '').replace(/^<\|/, '').replace(/\|>$/, '');
}

/**
 * Convert an arbitrary mono 16-bit PCM WAV into the canonical 16 kHz form the
 * recognizer (and DSH) expects. Used for the desktop "open a .wav" action.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} canonical WAV
 */
function normalizeToCanonical(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < 44
    || data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE'
    || data.toString('ascii', 12, 16) !== 'fmt '
    || data.toString('ascii', 36, 40) !== 'data') {
    throw new AudioError('Not a PCM WAV file');
  }
  const channels = data.readUInt16LE(22);
  const rate = data.readUInt32LE(24);
  const bits = data.readUInt16LE(34);
  if (bits !== 16) throw new AudioError('Only 16-bit PCM WAV is supported');
  const count = Math.floor(data.readUInt32LE(40) / 2 / Math.max(1, channels));
  const mono = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += data.readInt16LE(44 + (index * channels + channel) * 2);
    }
    mono[index] = sum / channels / 32768;
  }
  const samples = rate === 16000 ? mono : resampleLinear(mono, rate, 16000);
  return encodePcmWav(samples);
}

/** Linear-interpolation resampler; adequate for 24/44.1/48 kHz speech input. */
function resampleLinear(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(length);
  const last = input.length - 1;
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const left = Math.min(last, Math.floor(position));
    const right = Math.min(last, left + 1);
    const fraction = position - left;
    output[index] = input[left] * (1 - fraction) + input[right] * fraction;
  }
  return output;
}

/** Encode mono float samples as a canonical 16 kHz WAV byte string. */
function encodePcmWav(samples, sampleRate = 16000) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples.length * 2, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples.length * 2, 40);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    buffer.writeInt16LE(value < 0 ? value * 0x8000 : value * 0x7fff, 44 + index * 2);
  }
  return buffer;
}

/** Convert a recognized language tag into the hint vocabulary used everywhere. */
function normalizeLanguage(value) {
  const tag = stripLanguage(value);
  return LANGUAGES.includes(tag) ? tag : 'auto';
}

/* ---- packages/core/src/backends.mjs ---- */
/**
 * Recognition backends.
 *
 * Every backend speaks the same tiny interface:
 *
 *   transcribe(samples16k: Float32Array, language) -> Promise<{ text, language? }>
 *
 * so the microphone pipeline is identical on every host.
 *
 * - `createHostBackend` runs the recognizer in a Node/Electron *main* process
 *   (sherpa-onnx native, CPU). Used by the desktop app.
 * - `createRemoteBackend` posts canonical WAV to a small HTTP endpoint. Used by
 *   the web page and the mobile app when they are paired with a desktop, and
 *   by the DSH plugin when it is driven by the host.
 * - `createOnnxBackend` runs SenseVoice with onnxruntime-web inside the page.
 *   It needs a verified CMVN file next to the model; call `ready()` first.
 */


/** Base64-encode without depending on DOM or Node globals. */
function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** Normalise any rate to 16 kHz before encoding. */
function toWav(samples, rate) {
  const pcm = rate === TARGET_RATE ? samples : resample(samples, rate, TARGET_RATE);
  return encodeWav(pcm, TARGET_RATE);
}

/**
 * Recognizer owned by a host process.
 * @param {object} options
 * @param {object} options.recognizer value from `createRecognizer`
 * @param {string} [options.language]
 */
function createHostBackend(options) {
  const recognizer = options.recognizer;
  return {
    kind: 'host',
    async transcribe(samples, rate, language) {
      const result = await recognizer.transcribe(toWav(samples, rate || TARGET_RATE), language || options.language || 'auto');
      return { text: result.text, language: result.language, inferenceSeconds: result.inferenceSeconds };
    },
    dispose() { recognizer.dispose(); },
  };
}

/**
 * HTTP recognizer endpoint shared by mobile and the web fallback.
 * @param {{url: string, token?: string, fetchImpl?: Function}} options
 */
function createRemoteBackend(options) {
  const doFetch = options.fetchImpl || ((...args) => fetch(...args));
  return {
    kind: 'remote',
    async transcribe(samples, rate, language) {
      const wav = toWav(samples, rate || TARGET_RATE);
      const response = await doFetch(options.url.replace(/\/$/, '') + '/api/transcribe', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(options.token ? { authorization: 'Bearer ' + options.token } : {}),
        },
        body: JSON.stringify({ audioBase64: bytesToBase64(wav), language: language || 'auto' }),
      });
      if (!response.ok) throw new Error('Recognition failed (' + response.status + ')');
      const value = await response.json();
      return { text: String(value.text || ''), language: value.language };
    },
    dispose() {},
  };
}

/**
 * In-page onnxruntime-web recognizer.
 *
 * @param {object} options
 * @param {object} options.ort onnxruntime-web module
 * @param {(name: string) => Promise<ArrayBuffer|Uint8Array>} options.loadAsset resolves
 *   `model`, `tokens` and `cmvn` bytes
 * @param {string} [options.language]
 */
function createOnnxBackend(options) {
  let assets = null;
  const onWarning = typeof options.onWarning === 'function' ? options.onWarning : () => {};

  async function prepare() {
    if (assets) return assets;
    const [model, tokensText, cmvnText] = await Promise.all([
      options.loadAsset('model'),
      options.loadAsset('tokens').then((bytes) => new TextDecoder().decode(bytes)),
      options.loadAsset('cmvn').then((bytes) => new TextDecoder().decode(bytes)),
    ]);
    const cmvn = parseCmvn(cmvnText);
    if (!cmvn) throw new Error('The CMVN file is missing its shift/scale rows');
    const recognizer = createOnnxRecognizer({
      ort: options.ort,
      routes: () => URL.createObjectURL(new Blob([model], { type: 'application/octet-stream' })),
      tokens: parseTokens(tokensText),
      cmvn,
      language: options.language || 'auto',
      threads: options.threads,
      wasmBase: options.wasmBase,
      onWarning,
    });
    assets = {
      recognizer,
      async dispose() {
        recognizer.dispose();
        assets = null;
      },
    };
    return assets;
  }

  return {
    kind: 'onnx',
    ready: async () => {
      await prepare();
      return true;
    },
    async transcribe(samples, rate, language) {
      const { recognizer } = await prepare();
      const result = await recognizer.transcribe(rate === TARGET_RATE ? samples : resample(samples, rate, TARGET_RATE), language);
      return { text: result.text, language: result.language, emotion: result.emotion, event: result.event };
    },
    dispose: async () => {
      if (assets) await assets.dispose();
    },
  };
}

/**
 * In-page recognizer via the official sherpa-onnx WebAssembly build.
 *
 * Note: the published `sherpa-onnx-wasm-*` archives are purpose-built app
 * bundles (data + glue), not a reusable library, so the desktop app uses the
 * native host backend instead and mobile pairs with the desktop (see
 * `createRemoteBackend`). `createOnnxBackend` remains available when you place
 * a CMVN-normalised export next to the model.
 */
function describeBackendSupport(target) {
  const hosts = {
    dsh: 'host: sherpa-onnx native through DSH',
    desktop: 'host: sherpa-onnx native (Electron main process)',
    web: 'remote: desktop recognizer over the local network',
    mobile: 'remote: desktop recognizer over the local network',
  };
  return hosts[target] || 'unknown';
}

const voiceCore = Object.freeze({
  AudioError,
  CaptureError,
  DEFAULT_TUNING,
  DictationSession,
  LANGUAGES,
  LFR_SHIFT,
  LFR_WINDOW,
  MODEL_ASSETS,
  MicRecorder,
  Segmenter,
  TARGET_RATE,
  applyCmvn,
  applyLfr,
  bytesToBase64,
  computeFeatures,
  concat,
  countWords,
  createHostBackend,
  createOnnxBackend,
  createOnnxRecognizer,
  createRecognizer,
  createRemoteBackend,
  dayKey,
  decodeWav,
  defaultModelRoots,
  describeBackendSupport,
  describeCaptureError,
  detokenize,
  encodePcmWav,
  encodeWav,
  formatElapsed,
  fromBase64,
  greedy,
  hugsLeft,
  inspectModelDirectory,
  isCjk,
  joinText,
  langId,
  listMicrophones,
  locateModels,
  mapSenseVoiceInputs,
  normalizeLanguage,
  normalizeToCanonical,
  parseCmvn,
  parseTokens,
  prepareInsertion,
  requireSherpa,
  resample,
  resampleLinear,
  resolveAssetFiles,
  rms,
  slice,
  tidyTranscript,
  toDate,
  trimLeading,
  weekKey,
});

    const joinText = voiceCore.joinText;
    const formatElapsed = voiceCore.formatElapsed;
    const LANGUAGES = voiceCore.LANGUAGES;

    // ---------------------------------------------------------------------
    // Shared state
    // ---------------------------------------------------------------------

    const listeners = new Set();
    let state = {
      phase: 'idle',
      transcript: '',
      error: '',
      notice: '',
      elapsed: 0,
      level: 0,
      pending: 0,
      sessionId: undefined,
    };

    function setState(patch) {
      state = Object.assign({}, state, patch);
      for (const listener of [...listeners]) {
        try { listener(); } catch (error) { /* a listener must not break capture */ }
      }
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function snapshot() {
      return state;
    }

    function useStore() {
      return useSyncExternalStore(subscribe, snapshot, snapshot);
    }

    function reset(patch) {
      setState(Object.assign({
        phase: 'idle',
        transcript: '',
        error: '',
        notice: '',
        elapsed: 0,
        level: 0,
        pending: 0,
      }, patch || {}));
    }

    // ---------------------------------------------------------------------
    // Preferences
    // ---------------------------------------------------------------------

    function loadPrefs() {
      try {
        const raw = window.localStorage.getItem(PREFS_KEY);
        if (!raw) return { language: 'auto', mode: 'segmenter', deviceId: '' };
        const value = JSON.parse(raw);
        return {
          language: LANGUAGES.includes(value.language) ? value.language : 'auto',
          mode: value.mode === 'single' ? 'single' : 'segmenter',
          deviceId: typeof value.deviceId === 'string' ? value.deviceId : '',
        };
      } catch (error) {
        return { language: 'auto', mode: 'segmenter', deviceId: '' };
      }
    }

    const CONTEXT = Object.assign({
      remote: null,
      inputActions: null,
      sessionId: undefined,
    }, loadPrefs());

    function savePrefs(next) {
      Object.assign(CONTEXT, next);
      try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch (error) { /* private mode */ }
    }

    // ---------------------------------------------------------------------
    // Session controller
    // ---------------------------------------------------------------------

    const RUNTIME = {
      session: null,
      span: null,
      committed: '',
      runId: 0,
      sessionId: undefined,
      language: 'auto',
    };

    /** Recognition endpoint: the shared speech Remote (host, local model), or a host callback. */
    async function transcribeUnit(samples) {
      const rate = RUNTIME.session ? RUNTIME.session.recorder.rate : 16000;
      const pcm = rate === 16000 ? samples : voiceCore.resample(samples, rate, 16000);
      const audio = voiceCore.encodeWav(pcm, 16000);
      const request = { audioBase64: voiceCore.toBase64(audio), language: RUNTIME.language };
      if (CONTEXT.recognize) {
        const text = await CONTEXT.recognize(request);
        return String(text || '');
      }
      if (!CONTEXT.remote || !CONTEXT.remote.speech) throw new Error('Speech recognition is not connected.');
      const result = await CONTEXT.remote.speech.transcribe(request);
      if (!result || !result.ok) {
        const message = result && result.error && result.error.message
          ? result.error.message
          : 'Speech recognition failed.';
        throw new Error(message);
      }
      return String((result.value && result.value.text) || '');
    }

    function onStatus(event) {
      if (event.type === 'level') {
        setState({ level: event.level, elapsed: event.duration });
        return;
      }
      if (event.type === 'pending') {
        setState({
          pending: event.pending,
          phase: event.pending > 0 && state.phase === 'listening' ? 'transcribing' : state.phase === 'transcribing' && event.pending === 0 ? 'listening' : state.phase,
        });
        return;
      }
      if (event.type === 'interrupted') {
        setState({ notice: 'The browser paused this tab, so recording stopped. Your words so far are kept.' });
        return;
      }
      if (event.type === 'recognition-error') {
        setState({ error: event.message });
      }
    }

    async function begin() {
      if (RUNTIME.session) return;
      const runId = ++RUNTIME.runId;
      RUNTIME.language = CONTEXT.language;
      RUNTIME.committed = '';
      RUNTIME.sessionId = CONTEXT.sessionId;
      // Capture the caret ONCE; every insert later reuses this exact span.
      RUNTIME.span = CONTEXT.inputActions ? CONTEXT.inputActions.captureInsertion() : null;
      reset({ phase: 'requesting', sessionId: CONTEXT.sessionId });
      const session = new voiceCore.DictationSession({
        mode: CONTEXT.mode,
        language: RUNTIME.language,
        deviceId: CONTEXT.deviceId,
        transcribe: transcribeUnit,
        onStatus,
        onUnit: (text) => {
          if (runId !== RUNTIME.runId) return;
          RUNTIME.committed = joinText(RUNTIME.committed, text);
          setState({ transcript: RUNTIME.committed });
        },
      });
      RUNTIME.session = session;
      const started = await session.start();
      if (runId !== RUNTIME.runId) {
        await session.cancel();
        return;
      }
      if (started) {
        setState({ phase: 'listening' });
      } else {
        RUNTIME.session = null;
        setState({ phase: 'error', error: session.error || 'Could not start the microphone.' });
      }
    }

    /** Insert the whole transcript in one edit at the captured caret. */
    function insertWhole(text) {
      const value = String(text || '').trim();
      if (!value || !CONTEXT.inputActions) return false;
      const span = RUNTIME.span || CONTEXT.inputActions.captureInsertion();
      if (CONTEXT.inputActions.insertText(voiceCore.prepareInsertion(value, span), span)) {
        RUNTIME.span = null;
        return true;
      }
      return false;
    }

    async function finish() {
      const session = RUNTIME.session;
      if (!session) return;
      RUNTIME.session = null;
      setState({ phase: 'finishing', level: 0 });
      const outcome = await session.stop();
      const text = outcome.text || RUNTIME.committed;
      RUNTIME.committed = '';
      const inserted = insertWhole(text);
      if (inserted) {
        reset({ sessionId: RUNTIME.sessionId, notice: 'Inserted into your message.' });
      } else if (text) {
        reset({
          phase: 'review',
          transcript: text,
          sessionId: RUNTIME.sessionId,
          error: outcome.error || 'Your message changed while you spoke, so the transcript waits here.',
        });
      } else {
        reset({
          sessionId: RUNTIME.sessionId,
          error: outcome.error || 'No speech was recognised.',
        });
      }
    }

    async function cancel() {
      RUNTIME.runId += 1;
      const session = RUNTIME.session;
      RUNTIME.session = null;
      RUNTIME.committed = '';
      RUNTIME.span = null;
      if (session) await session.cancel();
      reset({ sessionId: RUNTIME.sessionId });
    }

    function insertReview() {
      RUNTIME.span = CONTEXT.inputActions ? CONTEXT.inputActions.captureInsertion() : null;
      if (insertWhole(state.transcript)) {
        reset({ sessionId: state.sessionId, notice: 'Inserted into your message.' });
      } else {
        setState({ error: 'Click into the message editor first, then press Insert.' });
      }
    }

    function dismissReview() {
      reset({ sessionId: state.sessionId });
    }

    async function copyTranscript(text) {
      if (!text) return false;
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        return false;
      }
    }

    // ---------------------------------------------------------------------
    // Icons
    // ---------------------------------------------------------------------

    function svg(props, children) {
      return h('svg', Object.assign({
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, props), children);
    }

    const MicIcon = ({ size = 18 }) => svg({ width: size, height: size },
      h('rect', { key: 'a', x: 9, y: 3, width: 6, height: 11, rx: 3 }),
      h('path', { key: 'b', d: 'M5 11a7 7 0 0 0 14 0' }),
      h('path', { key: 'c', d: 'M12 18v3' }),
      h('path', { key: 'd', d: 'M8.5 21h7' }));

    const StopIcon = ({ size = 13 }) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' },
      h('rect', { x: 5, y: 5, width: 14, height: 14, rx: 3 }));

    const CloseIcon = ({ size = 13 }) => svg({ width: size, height: size, strokeWidth: 2 },
      h('path', { key: 'a', d: 'M6 6l12 12' }),
      h('path', { key: 'b', d: 'M18 6L6 18' }));

    const VoiceIcon = ({ size = 16 }) => svg({ width: size, height: size },
      h('path', { key: 'a', d: 'M4 10v4' }),
      h('path', { key: 'b', d: 'M8 6v12' }),
      h('path', { key: 'c', d: 'M12 3v18' }),
      h('path', { key: 'd', d: 'M16 7v10' }),
      h('path', { key: 'e', d: 'M20 10v4' }));

    function Waveform({ level, active }) {
      const bars = [0.5, 0.85, 1, 0.7, 0.55];
      return h('span', { className: active ? 'vsd-wave is-live' : 'vsd-wave', 'aria-hidden': 'true' },
        bars.map((factor, index) => h('span', {
          key: index,
          style: { height: Math.max(3, Math.round((3 + level * 15 * factor) * 10) / 10) + 'px' },
        })));
    }

    // ---------------------------------------------------------------------
    // Composer control
    // ---------------------------------------------------------------------

    function statusText(s) {
      if (s.phase === 'requesting') return 'Allow microphone…';
      if (s.phase === 'finishing') return 'Transcribing…';
      if (s.phase === 'transcribing') return 'Transcribing…';
      if (s.phase === 'error') return 'Dictation failed';
      if (s.phase === 'review') return 'Transcript ready';
      if (s.phase === 'listening') return 'Listening';
      return 'Dictate';
    }

    function Activity(props) {
      const s = useStore();
      const { sessionId, inputActions, locked, onActiveChange, remote } = props;
      const active = s.phase !== 'idle';
      useEffect(() => {
        if (remote) CONTEXT.remote = remote;
        CONTEXT.inputActions = inputActions || null;
        CONTEXT.sessionId = sessionId;
      }, [remote, inputActions, sessionId]);
      useEffect(() => {
        if (typeof onActiveChange === 'function') onActiveChange(active);
        return () => { if (typeof onActiveChange === 'function') onActiveChange(false); };
      }, [active, onActiveChange]);
      // A Session switch invalidates the captured caret: stop rather than type
      // into a different conversation.
      useEffect(() => {
        if (RUNTIME.session && RUNTIME.sessionId !== sessionId) void finish();
      }, [sessionId]);

      if (!active) {
        return h('button', {
          type: 'button',
          className: 'vsd-trigger',
          title: 'Dictate (local speech recognition)',
          'aria-label': 'Start dictation',
          disabled: Boolean(locked) || !sessionId,
          onMouseDown: (event) => event.preventDefault(),
          onClick: (event) => {
            event.preventDefault();
            void begin();
          },
        }, h(MicIcon, { size: 18 }));
      }

      const listening = s.phase === 'listening';
      return h('div', { className: 'vsd-row', 'data-phase': s.phase },
        h('button', {
          type: 'button',
          className: 'vsd-round',
          title: 'Cancel dictation',
          'aria-label': 'Cancel dictation',
          onClick: () => { void cancel(); },
        }, h(CloseIcon, {})),
        h(Waveform, { level: s.level, active: listening }),
        h('span', { className: 'vsd-status', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'vsd-status-text' }, statusText(s)),
          (listening || s.phase === 'finishing') ? h('span', { className: 'vsd-clock' }, formatElapsed(s.elapsed)) : null),
        s.phase === 'review' && h('button', { type: 'button', className: 'vsd-inline', onClick: insertReview }, 'Insert'),
        s.phase === 'review' && h('button', {
          type: 'button',
          className: 'vsd-round',
          title: 'Discard transcript',
          'aria-label': 'Discard transcript',
          onClick: dismissReview,
        }, h(CloseIcon, {})),
        (listening || s.phase === 'requesting') && h('button', {
          type: 'button',
          className: 'vsd-round is-stop',
          title: 'Stop and insert',
          'aria-label': 'Stop dictation and insert',
          onClick: () => { void finish(); },
        }, h(StopIcon, {})),
        s.phase === 'error' && h('button', { type: 'button', className: 'vsd-inline', onClick: () => reset() }, 'Dismiss'),
      );
    }

    // ---------------------------------------------------------------------
    // Sidebar panel
    // ---------------------------------------------------------------------

    function useVoiceStackService() {
      const [snapshot, setSnapshot] = useState(null);
      useEffect(() => {
        let service = null;
        let unsubscribe = null;
        const attach = () => {
          const found = window.__voiceStackService || (CONTEXT.host && CONTEXT.host.voiceStack);
          if (!found || found === service) return;
          if (unsubscribe) unsubscribe();
          service = found;
          const update = () => {
            try { setSnapshot(service.snapshot()); } catch (error) { /* detached */ }
          };
          update();
          unsubscribe = service.subscribe(update);
        };
        attach();
        const timer = setInterval(attach, 1000);
        return () => {
          clearInterval(timer);
          if (unsubscribe) unsubscribe();
        };
      }, []);
      return snapshot;
    }

    function Dashboard() {
      const s = useStore();
      const host = useVoiceStackService();
      const [prefs, setPrefs] = useState(() => loadPrefs());
      const [devices, setDevices] = useState([]);
      const [copied, setCopied] = useState(false);
      const bodyRef = useRef(null);

      useEffect(() => {
        let alive = true;
        voiceCore.listMicrophones().then((found) => { if (alive) setDevices(found); });
        return () => { alive = false; };
      }, []);

      useEffect(() => {
        if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
      }, [s.transcript]);

      const update = (patch) => {
        const next = Object.assign({}, prefs, patch);
        setPrefs(next);
        savePrefs(next);
      };

      const recognized = s.transcript;
      const health = host || { status: 'checking', message: '' };
      const statusLine = health.status === 'ready'
        ? 'Recognizer ready from the local model cache — no download needed.'
        : health.status === 'unprepared'
          ? (health.message || 'Local model not found.')
          : health.status === 'error'
            ? (health.message || 'Recognizer failed to load.')
            : 'Checking the local recognizer…';

      const startOrStop = () => {
        if (RUNTIME.session) void finish();
        else void begin();
      };

      return h('div', { className: 'vsd-page' },
        h('header', { className: 'vsd-page-head' },
          h('div', null,
            h('h1', null, 'Voice dictation'),
            h('p', null, 'Speak into the chat. Text is inserted once, when you press Stop.')),
          h('button', {
            type: 'button',
            className: 'vsd-primary',
            onMouseDown: (event) => event.preventDefault(),
            onClick: startOrStop,
          }, RUNTIME.session ? 'Stop' : 'Start dictation')),

        h('section', { className: 'vsd-card' },
          h('div', { className: 'vsd-card-row' },
            h('span', {
              className: health.status === 'ready' ? 'vsd-dot is-ok' : health.status === 'error' ? 'vsd-dot is-bad' : 'vsd-dot',
            }),
            h('span', { className: 'vsd-card-title' }, 'Local recognizer'),
            h('span', { className: 'vsd-muted' }, health.status || 'checking')),
          h('p', { className: 'vsd-card-body' }, statusLine),
          health.dir ? h('code', { className: 'vsd-path' }, health.dir) : null,
          h('button', {
            type: 'button',
            className: 'vsd-inline',
            onClick: () => {
              const service = window.__voiceStackService;
              if (service && service.recheck) service.recheck();
            },
          }, 'Re-check cache')),

        h('section', { className: 'vsd-card' },
          h('div', { className: 'vsd-card-row' },
            h('span', { className: 'vsd-card-title' }, 'This session'),
            h('span', { className: 'vsd-muted' }, statusText(s))),
          h('div', { ref: bodyRef, className: 'vsd-transcript' },
            recognized
              ? h('p', null, recognized)
              : h('p', { className: 'vsd-muted' }, s.error || s.notice || 'Start dictation, then speak. Your words collect here and are inserted when you stop.')),
          h('div', { className: 'vsd-actions' },
            h('button', {
              type: 'button',
              className: 'vsd-inline',
              disabled: !recognized,
              onClick: () => copyTranscript(recognized).then((ok) => setCopied(ok)),
            }, copied ? 'Copied' : 'Copy'),
            s.phase === 'review'
              ? h('button', { type: 'button', className: 'vsd-inline', onClick: insertReview }, 'Insert into message')
              : null,
            s.phase !== 'idle'
              ? h('button', { type: 'button', className: 'vsd-inline', onClick: () => { void cancel(); } }, 'Discard')
              : null)),

        h('section', { className: 'vsd-card' },
          h('div', { className: 'vsd-card-row' }, h('span', { className: 'vsd-card-title' }, 'Settings')),
          h('label', { className: 'vsd-field' },
            h('span', null, 'Language'),
            h('select', {
              value: prefs.language,
              onChange: (event) => update({ language: event.target.value }),
            }, LANGUAGES.map((value) => h('option', { key: value, value }, value === 'auto' ? 'Auto-detect' : value)))),
          h('label', { className: 'vsd-field' },
            h('span', null, 'Microphone'),
            h('select', {
              value: prefs.deviceId,
              onChange: (event) => update({ deviceId: event.target.value }),
            },
              h('option', { value: '' }, 'System default'),
              devices.map((device) => h('option', { key: device.id, value: device.id }, device.label)))),
          h('label', { className: 'vsd-field' },
            h('span', null, 'Insertion'),
            h('select', {
              value: prefs.mode,
              onChange: (event) => update({ mode: event.target.value }),
            },
              h('option', { value: 'segmenter' }, 'Recognise after each pause (recommended)'),
              h('option', { value: 'single' }, 'One take for the whole session'))),
          h('p', { className: 'vsd-muted' }, 'Recognition runs on this machine from the model in the DSH cache. Audio never leaves the device.')),

        h('p', { className: 'vsd-foot' }, 'Switching apps keeps recording — background tabs are supported. Esc cancels.')));
    }

    // ---------------------------------------------------------------------
    // Styles
    // ---------------------------------------------------------------------

    const CSS = `
      .vsd-trigger{flex:none;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background 120ms ease,color 120ms ease}
      .vsd-trigger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);color:var(--dsw-alias-label-primary)}
      .vsd-trigger:disabled{opacity:.4;cursor:default}
      .vsd-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
      .vsd-row{display:flex;align-items:center;gap:8px;min-width:0;flex:1;height:28px;color:var(--dsw-alias-label-primary)}
      .vsd-status{display:inline-flex;align-items:center;gap:8px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
      .vsd-status-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .vsd-clock{font-size:11px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
      .vsd-round{flex:none;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:50%;background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent);color:var(--dsw-alias-label-secondary);cursor:pointer}
      .vsd-round:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent);color:var(--dsw-alias-label-primary)}
      .vsd-round.is-stop{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent)}
      .vsd-inline{border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font-size:11.5px;padding:3px 8px;cursor:pointer}
      .vsd-inline:disabled{opacity:.45;cursor:default}
      .vsd-inline:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
      .vsd-wave{display:inline-flex;align-items:center;gap:2px;height:18px;flex:none}
      .vsd-wave span{width:2.5px;min-height:3px;border-radius:2px;background:var(--dsw-alias-label-secondary);transition:height 90ms linear}
      .vsd-wave.is-live span{background:var(--dsw-alias-brand-primary)}
      .vsd-page{display:flex;flex-direction:column;gap:14px;padding:20px;max-width:760px;color:var(--dsw-alias-label-primary);overflow-y:auto}
      .vsd-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
      .vsd-page-head h1{margin:0 0 4px;font-size:18px;font-weight:600}
      .vsd-page-head p{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary)}
      .vsd-primary{border:0;border-radius:9px;background:var(--dsw-alias-brand-primary);color:#fff;font-size:13px;font-weight:600;padding:8px 14px;cursor:pointer;flex:none}
      .vsd-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}
      .vsd-card-row{display:flex;align-items:center;gap:8px}
      .vsd-card-title{font-size:13px;font-weight:600;flex:1;min-width:0}
      .vsd-card-body{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary);line-height:1.5}
      .vsd-muted{font-size:12px;color:var(--dsw-alias-label-secondary);margin:0}
      .vsd-path{font-size:11px;padding:6px 8px;border-radius:7px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent);overflow-wrap:anywhere}
      .vsd-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
      .vsd-dot.is-ok{background:#2fa76b}
      .vsd-dot.is-bad{background:#d64545}
      .vsd-transcript{min-height:72px;max-height:200px;overflow-y:auto;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent);padding:10px}
      .vsd-transcript p{margin:0;font-size:13px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
      .vsd-actions{display:flex;gap:8px;flex-wrap:wrap}
      .vsd-field{display:flex;align-items:center;gap:12px;font-size:12.5px}
      .vsd-field>span{width:110px;flex:none;color:var(--dsw-alias-label-secondary)}
      .vsd-field select{flex:1;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:inherit;font-size:12.5px;padding:5px 7px}
      .vsd-foot{margin:0;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
      @media (prefers-reduced-motion: reduce){.vsd-wave span,.vsd-trigger{transition:none}}
    `;

    // ---------------------------------------------------------------------
    // Registration
    // ---------------------------------------------------------------------

    /** Attach the host status surface (ctx.provide('voiceStack')) to the page. */
    function attachService(ctx) {
      try {
        const service = typeof ctx.get === 'function' ? ctx.get('voiceStack') : undefined;
        if (service) {
          window.__voiceStackService = service;
          CONTEXT.host = CONTEXT.host || {};
          CONTEXT.host.voiceStack = service;
        }
      } catch (error) {
        /* optional */
      }
    }

    const actions = {
      begin,
      finish,
      cancel,
      insertReview,
      dismissReview,
      status: () => state,
      transcribe: transcribeUnit,
      pref: (key) => CONTEXT[key],
      setPrefs: (patch) => savePrefs(Object.assign(loadPrefs(), patch)),
    };

    function registerUi(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.dshPlugin = PLUGIN_ID;
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => style.remove();
      });

      // Only Escape stops dictation. Blur and visibility changes are ignored on
      // purpose: switching to another application must not end a recording.
      ctx.effect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || !RUNTIME.session) return;
          event.preventDefault();
          event.stopPropagation();
          void cancel();
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      });

      ctx.effect(() => () => {
        const session = RUNTIME.session;
        RUNTIME.session = null;
        if (session) void session.cancel();
      });

      attachService(ctx);
      const timer = setInterval(() => attachService(ctx), 1500);
      ctx.effect(() => () => clearInterval(timer));

      ctx.slots.inject('conversation.input.activity', () => ctx.slots.register(
        {
          name: 'conversation.input.activity',
          id: PANEL_ID,
          locale: 'voice-dictation',
          inject: () => ({ remote: ctx.remote }),
        },
        Activity,
      ));

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 60,
          label: 'Voice',
          locale: 'voice-dictation',
        },
        () => h(VoiceIcon, { size: 16 }),
      ));

      ctx.slots.inject('main', () => ctx.slots.register(
        {
          name: 'main',
          key: PANEL_ID,
          locale: 'voice-dictation',
        },
        Dashboard,
      ));
    }

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        ctx.inject(['remote.speech'], (scope) => registerUi(scope));
      },
      /** Exposed for hosts (the Voice Stack app) that mount this half themselves. */
      actions,
    };
  },
});
