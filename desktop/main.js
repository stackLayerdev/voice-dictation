const { app, Tray, nativeImage, globalShortcut, clipboard, ipcMain, BrowserWindow, Menu, screen, session, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execSync, execFile, exec } = require('child_process');
const { svgIcon } = require('./tray-icon');
const { getModelStatus, startModelDownload, cancelModelDownload } = require('./model_manager');
const { processTranscript, learnCorrectionFromEdit } = require('./text_processor');

function getLogPath() {
  try { return path.join(app.getPath('userData'), 'app.log'); }
  catch (e) { return path.join(process.cwd(), 'app.log'); }
}
function logLine(...args) {
  const msg = `[${new Date().toISOString()}] ${args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}`;
  console.log(msg);
  try {
    const p = getLogPath();
    if (fs.existsSync(p) && fs.statSync(p).size > 262144) fs.writeFileSync(p, '');
    fs.appendFileSync(p, msg + '\n');
  } catch (e) { /* ignore log error */ }
}

process.on('uncaughtException', (e) => { logLine('UNCAUGHT:', e && e.stack ? e.stack : String(e)); });
process.on('unhandledRejection', (e) => { logLine('UNHANDLED REJECTION:', e && e.stack ? e.stack : String(e)); });

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');

if (process.platform === 'win32') {
  app.setAppUserModelId('com.voicedictation.app');
}

let tray = null;
let widgetWin = null;
let settingsWin = null;
let recognizer = null;
let recognizerPromise = null;
let isListening = false;
let audioBuffer = [];
let sampleRate = 16000;

const DEFAULT_SETTINGS = {
  hotkey: 'Control+Shift+V',
  language: 'auto',
  deviceId: '',
  autoStart: true,
  autoPaste: true,
  autoCopy: true,
  showPill: true,
  smartFormat: true,
  dictationMode: 'auto', // 'auto' | 'sentence' | 'numbered' | 'heading' | 'math'
  voiceBoost: 'auto',    // 'auto' | 'high' | 'off'
  modelType: 'sensevoice', // 'sensevoice' | 'whisper-base-en'
  idleMode: true,        // Stay idle until hotkey pressed; auto-unload after inactivity
  customDictionary: [],  // [{ from, to, learned?, enabled? }]
};
let settings = { ...DEFAULT_SETTINGS };

app.on('second-instance', (event, commandLine) => {
  logLine('Second instance triggered — args:', commandLine);
  if (Array.isArray(commandLine) && commandLine.includes('--toggle')) {
    if (typeof toggleDictation === 'function') toggleDictation();
    return;
  }
  if (widgetWin && !widgetWin.isDestroyed() && settings.showPill !== false) {
    widgetWin.show();
  }
  if (typeof showSettings === 'function') showSettings();
});

const gotTheLock = app.requestSingleInstanceLock();
logLine('gotTheLock result:', gotTheLock);
if (!gotTheLock) {
  logLine('Single instance lock not acquired — exiting duplicate process');
  app.quit();
} else {

  const isAutostartLaunch = process.argv.includes('--autostart');

  function getPasteHelperPath() {
    if (__dirname.includes('app.asar')) {
      const unpacked = path.join(__dirname.replace(/app\.asar(?:[\\/]|$)/, 'app.asar.unpacked'), 'paste-helper.exe');
      if (fs.existsSync(unpacked)) return unpacked;
    }
    const direct = path.join(__dirname, 'paste-helper.exe');
    if (fs.existsSync(direct) && !direct.includes('app.asar')) return direct;
    return null;
  }

  function triggerPaste() {
    const helper = getPasteHelperPath();
    if (helper) {
      execFile(helper, [], { windowsHide: true }, (err) => {
        if (err) logLine('paste-helper error:', err.message);
      });
    } else {
      logLine('paste-helper.exe missing on disk, using PowerShell SendKeys fallback');
      exec('powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; $w.SendKeys(\'^v\')"', { windowsHide: true }, (err) => {
        if (err) logLine('PowerShell SendKeys error:', err.message);
      });
    }
  }

  const ICON = path.join(__dirname, 'icon.png');
  function getSettingsPath() {
    try { return path.join((app && app.getPath) ? app.getPath('userData') : process.cwd(), 'settings.json'); }
    catch (e) { return path.join(process.cwd(), 'settings.json'); }
  }
  const TARGET_RATE = 16000;
  const RUN_KEY = 'VoiceDictation';

  let appStatus = { engine: 'loading', error: '' };
  let hotkeyStatus = { requestedHotkey: DEFAULT_SETTINGS.hotkey, activeHotkey: '', conflict: false };
  let history = [];
  let trayFrame = 0;
  let trayTimer = null;
  let trayKind = 'idle';

  /* ---------- settings ---------- */
  function loadSettings() {
    try {
      const sp = getSettingsPath();
      if (fs.existsSync(sp)) {
        settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(sp, 'utf8')) };
      }
    } catch (e) { /* keep defaults */ }
    return settings;
  }
  function saveSettings() {
    try { fs.writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2)); } catch (e) { /* ignore */ }
  }

  /* ---------- persistent history ---------- */
  function getHistoryFilePath() {
    try {
      const dir = (app && app.getPath) ? app.getPath('userData') : process.cwd();
      return path.join(dir, 'spoken_history.json');
    } catch (e) {
      return path.join(process.cwd(), 'spoken_history.json');
    }
  }

  function loadHistory() {
    try {
      const hp = getHistoryFilePath();
      if (fs.existsSync(hp)) {
        const raw = fs.readFileSync(hp, 'utf8');
        history = JSON.parse(raw);
        if (!Array.isArray(history)) history = [];
      } else {
        history = [];
        fs.writeFileSync(hp, JSON.stringify([], null, 2), 'utf8');
      }
    } catch (e) {
      logLine('Failed to load spoken history:', e.message);
      history = [];
    }
    return history;
  }

  function saveHistoryToFile() {
    try {
      const hp = getHistoryFilePath();
      fs.writeFileSync(hp, JSON.stringify(history, null, 2), 'utf8');
      logLine(`Saved ${history.length} spoken items to: ${hp}`);
    } catch (e) {
      logLine('Failed to save spoken history:', e.message);
    }
  }

  /* ---------- auto startup ---------- */
  function isAutoStartEnabled() {
    if (process.platform !== 'win32') return false;
    try {
      execSync(`reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v ${RUN_KEY}`, { encoding: 'utf8', windowsHide: true });
      return true;
    } catch (e) { return false; }
  }
  function setAutoStart(enable) {
    if (process.platform !== 'win32') return;
    try {
      if (enable) {
        execSync(`reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v ${RUN_KEY} /t REG_SZ /d "\\"${process.execPath}\\" --autostart" /f`, { windowsHide: true });
      } else {
        execSync(`reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v ${RUN_KEY} /f`, { windowsHide: true });
      }
    } catch (e) { logLine('autostart failed:', e.message); }
  }

  /* ---------- tray animation ---------- */
  function setTrayKind(kind) {
    trayKind = kind;
    trayFrame = 0;
    if (trayTimer) clearInterval(trayTimer);
    updateTrayImage();
    if (kind === 'idle' || kind === 'done') {
      if (kind === 'done') {
        trayTimer = setInterval(() => {
          trayFrame += 1;
          if (trayFrame > 6) { clearInterval(trayTimer); trayTimer = null; setTrayKind('idle'); }
          else updateTrayImage();
        }, 120);
      }
      return;
    }
    trayTimer = setInterval(() => {
      trayFrame += 1;
      updateTrayImage();
    }, 90);
  }
  function updateTrayImage() {
    if (!tray) return;
    try {
      if (process.platform !== 'win32') {
        let kind = trayKind;
        let frame = trayFrame;
        if (kind === 'done') frame = Math.min(frame, 6);
        tray.setImage(svgIcon(kind, frame));
      }
    } catch (e) {}
    const hk = hotkeyStatus.activeHotkey ? ` (${hotkeyStatus.activeHotkey.replace(/Control/g, 'Ctrl')})` : '';
    tray.setToolTip(trayKind === 'listening' ? 'Voice Dictation - Listening…' : trayKind === 'processing' ? 'Voice Dictation - Converting…' : `Voice Dictation${hk}`);
  }

  /* ---------- audio helpers ---------- */
  function concat(chunks) {
    let total = 0; for (const c of chunks) total += c.length;
    const out = new Float32Array(total); let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  /* ---------- model resolution ---------- */
  function defaultModelRoots() {
    const roots = [];
    const home = process.env.USERPROFILE || process.env.HOME || '';
    if (process.env.DSH_SPEECH_MODEL_DIR) roots.push(process.env.DSH_SPEECH_MODEL_DIR);
    if (home) roots.push(path.join(home, '.dsh', 'speech-to-text', 'sensevoice'));
    if (home) roots.push(path.join(home, '.dsh', 'speech-to-text', 'sensevoice', 'models'));
    roots.push(path.join(__dirname, 'models'));
    return roots;
  }
  function assetLayouts(root) {
    const m = 'model.int8.onnx', t = 'tokens.txt', v = 'silero_vad.onnx';
    return [
      { model: path.join(root, 'models', m), tokens: path.join(root, 'models', t), vad: path.join(root, 'models', v) },
      { model: path.join(root, 'models', 'sensevoice-onnx', m), tokens: path.join(root, 'models', 'sensevoice-onnx', t), vad: path.join(root, 'models', 'silero', v) },
      { model: path.join(root, m), tokens: path.join(root, t), vad: path.join(root, v) },
      { model: path.join(root, 'sensevoice-onnx', m), tokens: path.join(root, 'sensevoice-onnx', t), vad: path.join(root, 'silero', v) },
    ];
  }
  function resolveAssetFiles(dir) {
    for (const layout of assetLayouts(dir)) {
      if (fs.existsSync(layout.model) && fs.existsSync(layout.tokens) && fs.existsSync(layout.vad)) return layout;
    }
    return null;
  }
  async function locateModels() {
    for (const root of defaultModelRoots()) {
      const files = resolveAssetFiles(root);
      if (files) return { ok: true, dir: root, files };
    }
    return { ok: false, dir: '', reason: 'missing' };
  }

  function broadcastAppStatus() {
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('app-status', {
        ...appStatus,
        recognizerReady: !!recognizer
      });
    }
  }

  let idleUnloadTimer = null;
  function scheduleIdleUnload() {
    if (idleUnloadTimer) clearTimeout(idleUnloadTimer);
    if (settings.idleMode === false) return;
    idleUnloadTimer = setTimeout(() => {
      if (!isListening && recognizer) {
        recognizer = null;
        appStatus = { engine: 'idle', error: '', modelType: settings.modelType || 'sensevoice' };
        broadcastAppStatus();
        logLine('Recognizer unloaded after idle timeout to save memory');
      }
    }, 5 * 60 * 1000);
  }

  /* ---------- recognizer ---------- */
  async function ensureRecognizer() {
    if (recognizer) {
      scheduleIdleUnload();
      return recognizer;
    }
    if (recognizerPromise) return recognizerPromise;
    const activeModelType = settings.modelType || 'sensevoice';
    appStatus = { engine: 'loading', error: '', modelType: activeModelType };
    broadcastAppStatus();
    recognizerPromise = (async () => {
      try {
        const found = getModelStatus(app.getPath('userData'), activeModelType);
        if (!found.ready) {
          appStatus = { engine: 'needs-model', error: 'Speech model not downloaded', modelType: activeModelType };
          broadcastAppStatus();
          throw new Error('No local speech model found. Download from Dashboard.');
        }
        const os = require('os');
        const threads = Math.min(4, Math.max(2, Math.floor((os.cpus().length || 4) / 2)));
        const sherpa = require('sherpa-onnx-node');
        let modelConfig;
        if (activeModelType === 'whisper-base-en') {
          logLine('Loading Whisper Base.en Int8 model from:', found.directory);
          modelConfig = {
            whisper: { encoder: found.encoderPath, decoder: found.decoderPath, language: 'en', task: 'transcribe' },
            tokens: found.tokensPath,
            numThreads: threads,
            provider: 'cpu',
            debug: 0,
          };
        } else {
          logLine('Loading SenseVoice model from:', found.modelPath);
          modelConfig = {
            senseVoice: { model: found.modelPath, language: settings.language || 'auto', useInverseTextNormalization: 1 },
            tokens: found.tokensPath,
            numThreads: threads,
            provider: 'cpu',
            debug: 0,
          };
        }
        const cfg = {
          featConfig: { sampleRate: 16000, featureDim: 80 },
          modelConfig,
        };
        recognizer = typeof sherpa.OfflineRecognizer.createAsync === 'function'
          ? await sherpa.OfflineRecognizer.createAsync(cfg)
          : new sherpa.OfflineRecognizer(cfg);
        logLine(`Recognizer ready (${activeModelType}, ${threads} threads)`);
        appStatus = { engine: 'ready', error: '', modelSize: found.sizeMB, modelType: activeModelType };
        broadcastAppStatus();
        scheduleIdleUnload();
        return recognizer;
      } catch (err) {
        if (!appStatus.engine || appStatus.engine !== 'needs-model') {
          appStatus = { engine: 'error', error: err.message, modelType: activeModelType };
        }
        broadcastAppStatus();
        throw err;
      }
    })();
    try {
      return await recognizerPromise;
    } finally {
      recognizerPromise = null;
    }
  }

  function resample(input, fromRate, toRate) {
    if (fromRate === toRate) return input;
    const ratio = fromRate / toRate;
    const length = Math.max(1, Math.round(input.length / ratio));
    const out = new Float32Array(length); const last = input.length - 1;
    for (let i = 0; i < length; i += 1) {
      const pos = i * ratio; const l = Math.min(last, Math.floor(pos)); const r = Math.min(last, l + 1);
      const f = pos - l; out[i] = input[l] * (1 - f) + input[r] * f;
    }
    return out;
  }

  function splitAudioIntoChunks(samples, sampleRate, minChunkSec = 15, maxChunkSec = 25) {
    const minSamples = Math.floor(minChunkSec * sampleRate);
    const maxSamples = Math.floor(maxChunkSec * sampleRate);
    const overlapSamples = Math.floor(0.35 * sampleRate);
    const chunks = [];
    let offset = 0;

    while (offset < samples.length) {
      const remaining = samples.length - offset;
      if (remaining <= maxSamples) {
        chunks.push(samples.subarray(offset));
        break;
      }

      // Find 100ms window with minimum energy between minSamples and maxSamples
      const searchStart = offset + minSamples;
      const searchEnd = Math.min(offset + maxSamples, samples.length);
      const windowSize = Math.floor(sampleRate * 0.1);
      let bestSplit = searchEnd;
      let minEnergy = Infinity;
      const step = Math.floor(sampleRate * 0.05);

      for (let i = searchStart; i <= searchEnd - windowSize; i += step) {
        let sumSq = 0;
        for (let j = 0; j < windowSize; j += 4) {
          const s = samples[i + j];
          sumSq += s * s;
        }
        if (sumSq < minEnergy) {
          minEnergy = sumSq;
          bestSplit = i + Math.floor(windowSize / 2);
        }
      }

      chunks.push(samples.subarray(offset, bestSplit));
      offset = Math.max(offset + 1, bestSplit - overlapSamples);
    }
    return chunks;
  }

  function normalizeAndEnhanceAudio(pcm, boostMode = 'auto') {
    const len = pcm.length;
    if (!len) return { samples: pcm, rawPeak: 0, finalPeak: 0, gainApplied: 1 };

    // 1. Remove DC offset
    let mean = 0;
    for (let i = 0; i < len; i += 1) mean += pcm[i];
    mean /= len;

    const out = new Float32Array(len);
    let rawPeak = 0;
    let sumSq = 0;
    for (let i = 0; i < len; i += 1) {
      const v = Math.max(-1, Math.min(1, pcm[i] - mean));
      out[i] = v;
      const a = v < 0 ? -v : v;
      if (a > rawPeak) rawPeak = a;
      sumSq += v * v;
    }

    if (rawPeak < 0.00008 || boostMode === 'off') {
      return { samples: out, rawPeak, finalPeak: rawPeak, gainApplied: 1 };
    }

    const rms = Math.sqrt(sumSq / len);
    const isHigh = boostMode === 'high';
    const targetRms = isHigh ? 0.16 : 0.11;
    const targetPeak = isHigh ? 0.88 : 0.78;
    const maxGain = isHigh ? 22 : 12;

    // Adaptive gain lifts quiet/low-voiced speech while soft-limiting loud peaks
    let gain = 1;
    if (rms > 0.0001 && rms < targetRms) {
      gain = Math.min(maxGain, targetRms / rms);
    } else if (rawPeak < targetPeak * 0.65) {
      gain = Math.min(maxGain, targetPeak / rawPeak);
    }

    if (gain <= 1.05) {
      return { samples: out, rawPeak, finalPeak: rawPeak, gainApplied: 1 };
    }

    let finalPeak = 0;
    for (let i = 0; i < len; i += 1) {
      let s = out[i] * gain;
      // Soft-knee limiter above 0.85 to prevent harsh clipping on consonants
      if (s > 0.85 || s < -0.85) {
        s = Math.tanh(s);
      }
      out[i] = s;
      const a = s < 0 ? -s : s;
      if (a > finalPeak) finalPeak = a;
    }

    return { samples: out, rawPeak, finalPeak, gainApplied: gain };
  }

  async function transcribeBuffer(samples, rate) {
    const engine = await ensureRecognizer();
    const pcm = rate === 16000 ? samples : resample(samples, rate, 16000);
    const boostMode = settings.voiceBoost || 'auto';
    const { samples: enhanced, rawPeak, finalPeak, gainApplied } = normalizeAndEnhanceAudio(pcm, boostMode);

    logLine(`Audio peak amplitude: ${rawPeak.toFixed(5)} -> boosted: ${finalPeak.toFixed(5)} (gain ${gainApplied.toFixed(2)}x, mode=${boostMode}, ${enhanced.length} samples @ 16kHz)`);
    if (rawPeak < 0.00008) {
      return { text: '', rawText: '' };
    }

    // Split audio into natural 15-25s chunks with slight overlap to avoid ONNX memory explosion
    const chunks = splitAudioIntoChunks(enhanced, 16000, 15, 25);
    logLine(`Transcribing ${chunks.length} audio chunk(s) totaling ${(enhanced.length / 16000).toFixed(1)}s`);

    const results = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      // Yield to Electron main thread message pump between chunks so Windows never freezes
      if (i > 0) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }

      try {
        const stream = engine.createStream();
        stream.acceptWaveform({ sampleRate: 16000, samples: chunk });
        engine.decode(stream);
        const res = engine.getResult(stream);
        const segmentText = String(res && res.text ? res.text : '').replace(/<\|[^|]*\|>/g, '').trim();
        if (segmentText) {
          results.push(segmentText);
        }
      } catch (chunkErr) {
        logLine(`Error decoding chunk ${i + 1}/${chunks.length}:`, chunkErr.message);
      }
    }

    const rawText = results.join(' ').trim();
    const text = processTranscript(rawText, {
      smartFormat: settings.smartFormat !== false,
      dictationMode: settings.dictationMode || 'auto',
      customDictionary: settings.customDictionary || [],
    });
    return { text, rawText };
  }

  /* ---------- windows & ui ---------- */
  function broadcastState(state) {
    if (widgetWin && !widgetWin.isDestroyed()) {
      widgetWin.webContents.send('dictation-state', state);
    }
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('dictation-state', state);
    }
  }

  function broadcastHotkeyStatus() {
    if (widgetWin && !widgetWin.isDestroyed()) {
      widgetWin.webContents.send('hotkey-status', hotkeyStatus);
    }
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('hotkey-status', hotkeyStatus);
    }
    refreshTrayMenu();
    updateTrayImage();
  }

  function broadcastHistory() {
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('history-update', history);
    }
  }

  const PILL_WIDTH = 94;
  const PILL_HEIGHT = 28;

  function createFloatingPill() {
    const { width, height } = screen.getPrimaryDisplay().workArea;
    const w = PILL_WIDTH;
    const h = PILL_HEIGHT;
    const x = Math.round((width - w) / 2);
    const y = height - h - 14;

    widgetWin = new BrowserWindow({
      width: w,
      height: h,
      minWidth: w,
      maxWidth: w,
      minHeight: h,
      maxHeight: h,
      useContentSize: true,
      x,
      y,
      show: settings.showPill !== false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      focusable: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      icon: ICON,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });

    widgetWin.on('will-resize', (e) => e.preventDefault());
    widgetWin.on('maximize', () => {
      widgetWin.unmaximize();
      widgetWin.setBounds({ width: PILL_WIDTH, height: PILL_HEIGHT });
    });

    widgetWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    widgetWin.setAlwaysOnTop(true, 'screen-saver');
    widgetWin.loadFile(path.join(__dirname, 'index.html'));
    widgetWin.webContents.on('console-message', (e, level, message, line, sourceId) => {
      logLine(`[Pill Console] ${message}`);
    });
    widgetWin.webContents.once('did-finish-load', () => {
      logLine('Floating pill loaded at bounds:', widgetWin.getBounds(), 'visible:', widgetWin.isVisible());
      broadcastHotkeyStatus();
    });
    widgetWin.webContents.on('did-fail-load', (e, code, desc) => {
      logLine('Floating pill failed to load:', code, desc);
    });
  }

  function createSettingsWindow(showNow) {
    settingsWin = new BrowserWindow({
      width: 980,
      height: 640,
      minWidth: 840,
      minHeight: 540,
      title: 'Voice Dictation Dashboard',
      center: true,
      show: !!showNow,
      resizable: true,
      frame: false,
      autoHideMenuBar: true,
      backgroundColor: '#080c18',
      icon: ICON,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const nextDashboard = path.join(__dirname, 'appui', 'out', 'index.html');
    if (fs.existsSync(nextDashboard)) {
      settingsWin.loadFile(nextDashboard);
    } else {
      settingsWin.loadFile(path.join(__dirname, 'settings.html'));
    }
    settingsWin.webContents.on('console-message', (e, level, message, line, sourceId) => {
      logLine(`[Settings Console] ${message}`);
    });

    settingsWin.once('ready-to-show', () => {
      if (showNow) {
        settingsWin.show();
        settingsWin.focus();
        settingsWin.setAlwaysOnTop(true);
        setTimeout(() => {
          if (settingsWin && !settingsWin.isDestroyed()) {
            settingsWin.setAlwaysOnTop(false);
          }
        }, 300);
      }
    });

    settingsWin.webContents.once('did-finish-load', () => {
      broadcastAppStatus();
      broadcastHotkeyStatus();
      broadcastHistory();
    });
    settingsWin.on('close', (e) => {
      if (!app.isQuitting) {
        e.preventDefault();
        settingsWin.hide();
      }
    });
  }

  function showSettings() {
    logLine('showSettings invoked');
    if (!settingsWin || settingsWin.isDestroyed()) {
      createSettingsWindow(true);
    } else {
      if (settingsWin.isMinimized()) settingsWin.restore();
      settingsWin.show();
      settingsWin.focus();
      try { settingsWin.moveTop(); } catch (e) {}
      settingsWin.setAlwaysOnTop(true);
      setTimeout(() => {
        if (settingsWin && !settingsWin.isDestroyed()) {
          settingsWin.setAlwaysOnTop(false);
        }
      }, 300);
    }
    broadcastAppStatus();
    broadcastHotkeyStatus();
    broadcastHistory();
  }

  /* ---------- dictation flow ---------- */
  async function toggleDictation() {
    if (isListening) { await stopDictation(); } else { startDictation(); }
  }
  function startDictation() {
    audioBuffer = [];
    sampleRate = TARGET_RATE;
    isListening = true;
    logLine('Dictation started');
    setTrayKind('listening');
    broadcastState({ listening: true });
    // Warm up recognizer in background while user speaks (lazy idle loading)
    ensureRecognizer().catch((e) => logLine('Lazy recognizer warmup failed:', e.message));
  }
  async function stopDictation() {
    isListening = false;
    if (trayTimer) clearInterval(trayTimer);
    setTrayKind('processing');
    broadcastState({ processing: true });

    await new Promise((r) => setTimeout(r, 150));

    const samples = concat(audioBuffer);
    audioBuffer = [];
    logLine(`Processing speech audio: ${samples.length} samples at ${sampleRate} Hz (${(samples.length / sampleRate).toFixed(2)}s)`);

    if (!samples || samples.length < sampleRate * 0.2) {
      logLine('Audio buffer too short or empty, resetting to idle');
      setTrayKind('idle');
      broadcastState({ done: true, message: samples.length === 0 ? 'No mic audio' : 'Too short' });
      return;
    }
    let doneMsg = '✓ Pasted!';
    try {
      const { text, rawText } = await transcribeBuffer(samples, sampleRate);
      logLine('Speech recognition result:', text || '<empty>');
      if (text) {
        const item = {
          id: 'spk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          actor: 'User',
          text,
          rawText,
          mode: settings.dictationMode || 'auto',
          timestamp: new Date().toISOString(),
          timeFormatted: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          dateFormatted: new Date().toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }),
          duration: (samples.length / sampleRate).toFixed(1) + 's',
          words: text.trim().split(/\s+/).filter(Boolean).length,
          language: settings.language || 'auto',
        };
        history.unshift(item);
        if (history.length > 500) history = history.slice(0, 500);
        saveHistoryToFile();
        broadcastHistory();

        if (settings.autoCopy !== false || settings.autoPaste !== false) {
          clipboard.writeText(text);
        }
        if (settings.autoPaste !== false) {
          setTimeout(() => {
            try { triggerPaste(); } catch (e) { logLine('paste helper error:', e.message); }
          }, 60);
        } else {
          doneMsg = '✓ Copied!';
        }
      } else {
        doneMsg = 'No speech';
      }
    } catch (err) {
      logLine('Dictation error:', err.message);
      doneMsg = 'Error';
    } finally {
      setTrayKind('done');
      broadcastState({ done: true, message: doneMsg });
    }
  }

  ipcMain.on('audio-chunk', (event, { samples, rate }) => {
    if (!isListening || !samples) return;
    sampleRate = rate || TARGET_RATE;
    const arr = (samples instanceof Float32Array) ? samples : Float32Array.from(samples);
    audioBuffer.push(arr);

    // Safeguard: cap audio buffer at ~15 minutes of speech to protect system memory
    const maxChunks = Math.floor((15 * 60 * sampleRate) / Math.max(1, arr.length));
    if (audioBuffer.length > maxChunks) {
      logLine('Audio buffer reached 15-minute ceiling; stopping capture.');
      stopDictation().catch((e) => logLine('Auto-stop error:', e.message));
    }
  });
  ipcMain.on('dictation-toggle', () => toggleDictation());
  ipcMain.on('open-settings', () => showSettings());
  ipcMain.on('copy-text', (event, text) => {
    if (text) clipboard.writeText(String(text));
  });
  ipcMain.on('history-get', (event) => event.returnValue = history);
  ipcMain.on('history-get-path', (event) => event.returnValue = getHistoryFilePath());
  ipcMain.on('history-open-file', () => {
    const hp = getHistoryFilePath();
    if (!fs.existsSync(hp)) saveHistoryToFile();
    shell.openPath(hp).catch(() => shell.showItemInFolder(hp));
  });
  ipcMain.on('history-clear', () => {
    history = [];
    saveHistoryToFile();
    broadcastHistory();
  });
  ipcMain.on('pill-get-pos', (event) => {
    if (widgetWin && !widgetWin.isDestroyed()) {
      const [x, y] = widgetWin.getPosition();
      event.returnValue = { x, y };
    } else {
      event.returnValue = null;
    }
  });
  ipcMain.on('pill-set-pos', (event, { x, y }) => {
    if (widgetWin && !widgetWin.isDestroyed()) {
      try {
        const point = screen.getCursorScreenPoint ? screen.getCursorScreenPoint() : { x: Math.round(x), y: Math.round(y) };
        const display = screen.getDisplayNearestPoint(point) || screen.getPrimaryDisplay();
        const area = display.workArea;

        // Clamp to screen workArea so it can never snap or go offscreen
        const clampedX = Math.max(area.x, Math.min(area.x + area.width - PILL_WIDTH, Math.round(x)));
        // Keep at least 6px below the top of screen so Windows 11 Aero Snap NEVER triggers
        const clampedY = Math.max(area.y + 6, Math.min(area.y + area.height - PILL_HEIGHT - 4, Math.round(y)));

        widgetWin.setBounds({
          x: clampedX,
          y: clampedY,
          width: PILL_WIDTH,
          height: PILL_HEIGHT
        });
      } catch (err) {
        widgetWin.setBounds({
          x: Math.round(x),
          y: Math.round(y),
          width: PILL_WIDTH,
          height: PILL_HEIGHT
        });
      }
    }
  });
  ipcMain.on('renderer-log', (event, args) => {
    logLine('[Renderer]', ...(Array.isArray(args) ? args : [args]));
  });

  ipcMain.on('pill-context-menu', () => {
    const currentMode = settings.dictationMode || 'auto';
    const setMode = (m) => {
      settings.dictationMode = m;
      saveSettings();
      if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.webContents.send('settings-update', settings);
      }
    };
    const menu = Menu.buildFromTemplate([
      { label: '📊 Open Dashboard', click: () => showSettings() },
      { label: isListening ? '⏹️ Stop Dictation' : '🎙️ Start Dictation', click: () => toggleDictation() },
      { type: 'separator' },
      {
        label: '✍️ Dictation Mode',
        submenu: [
          { label: 'Auto (Smart + Math/Dots)', type: 'radio', checked: currentMode === 'auto', click: () => setMode('auto') },
          { label: 'Sentence / Paragraph', type: 'radio', checked: currentMode === 'sentence', click: () => setMode('sentence') },
          { label: 'Numbered List (1. 2. 3.)', type: 'radio', checked: currentMode === 'numbered', click: () => setMode('numbered') },
          { label: 'Heading & Keywords', type: 'radio', checked: currentMode === 'heading', click: () => setMode('heading') },
          { label: 'Math & Technical', type: 'radio', checked: currentMode === 'math', click: () => setMode('math') },
        ],
      },
      { type: 'separator' },
      { label: '❌ Exit Voice Dictation', click: () => { app.isQuitting = true; app.quit(); } }
    ]);
    if (widgetWin && !widgetWin.isDestroyed()) {
      menu.popup({ window: widgetWin });
    }
  });

  ipcMain.on('app-quit', () => {
    app.isQuitting = true;
    app.quit();
  });

  ipcMain.on('history-delete-item', (event, id) => {
    history = history.filter(h => h.id !== id);
    saveHistoryToFile();
    broadcastHistory();
  });

  ipcMain.handle('history-update-item', async (event, { id, newText, learn }) => {
    const idx = history.findIndex(h => h.id === id);
    if (idx === -1) return { updated: false };
    const oldText = history[idx].text;
    const cleaned = String(newText || '').trim();
    if (!cleaned) return { updated: false };

    history[idx].text = cleaned;
    history[idx].words = cleaned.split(/\s+/).filter(Boolean).length;
    history[idx].edited = true;
    saveHistoryToFile();
    broadcastHistory();

    let learnedRule = null;
    if (learn !== false) {
      learnedRule = learnCorrectionFromEdit(oldText, cleaned);
      if (learnedRule) {
        const dict = Array.isArray(settings.customDictionary) ? [...settings.customDictionary] : [];
        const exists = dict.some(r => r.from.toLowerCase() === learnedRule.from.toLowerCase());
        if (!exists) {
          dict.unshift(learnedRule);
          settings.customDictionary = dict.slice(0, 200);
          saveSettings();
          if (settingsWin && !settingsWin.isDestroyed()) {
            settingsWin.webContents.send('settings-update', settings);
          }
          logLine(`Learned correction rule: "${learnedRule.from}" -> "${learnedRule.to}"`);
        }
      }
    }
    return { updated: true, learnedRule };
  });

  ipcMain.on('history-export', async () => {
    try {
      const res = await dialog.showSaveDialog(settingsWin || widgetWin, {
        title: 'Export Spoken History',
        defaultPath: 'spoken_history.json',
        filters: [{ name: 'JSON Files', extensions: ['json'] }]
      });
      if (!res.canceled && res.filePath) {
        fs.writeFileSync(res.filePath, JSON.stringify(history, null, 2), 'utf8');
      }
    } catch (e) {
      logLine('History export failed:', e.message);
    }
  });

  ipcMain.handle('history-import', async () => {
    try {
      const res = await dialog.showOpenDialog(settingsWin || widgetWin, {
        title: 'Import Spoken History',
        filters: [{ name: 'JSON Files', extensions: ['json'] }],
        properties: ['openFile']
      });
      if (!res.canceled && res.filePaths && res.filePaths[0]) {
        const raw = fs.readFileSync(res.filePaths[0], 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          history = parsed;
          saveHistoryToFile();
          broadcastHistory();
          return history;
        }
      }
    } catch (e) {
      logLine('History import failed:', e.message);
    }
    return history;
  });

  function refreshTrayMenu() {
    if (!tray) return;
    const hkLabel = hotkeyStatus.activeHotkey
      ? `Hotkey: ${hotkeyStatus.activeHotkey.replace(/Control/g, 'Ctrl')}${hotkeyStatus.conflict ? ' (fallback)' : ''}`
      : 'Hotkey: unavailable (use pill)';
    const menu = Menu.buildFromTemplate([
      { label: 'Open Voice Dictation', click: () => showSettings() },
      { label: isListening ? 'Stop Dictation' : 'Start Dictation', click: () => toggleDictation() },
      { type: 'separator' },
      { label: hkLabel, enabled: false },
      {
        label: 'Show floating pill',
        type: 'checkbox',
        checked: settings.showPill !== false,
        click: (item) => {
          settings.showPill = item.checked;
          saveSettings();
          if (widgetWin && !widgetWin.isDestroyed()) {
            if (settings.showPill) widgetWin.show();
            else widgetWin.hide();
          }
        },
      },
      {
        label: 'Run at startup',
        type: 'checkbox',
        checked: settings.autoStart,
        click: (item) => {
          settings.autoStart = item.checked;
          saveSettings();
          setAutoStart(settings.autoStart);
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
    ]);
    tray.setContextMenu(menu);
  }

  function getTrayIconPath() {
    const candidates = [
      path.join(process.resourcesPath || '', '..', 'voice-dictation.ico'),
      path.join(app.getPath('userData'), 'app.ico'),
      path.join(__dirname, 'icon.ico'),
      path.join(__dirname, 'icon.png')
    ];
    for (const c of candidates) {
      try {
        if (c && fs.existsSync(c)) return c;
      } catch (e) {}
    }
    return path.join(__dirname, 'icon.png');
  }

  function createTray() {
    try {
      const icoPath = getTrayIconPath();
      logLine('createTray using path:', icoPath);
      tray = new Tray(icoPath);
      tray.setToolTip('Voice Dictation — Press F8 to dictate');
      refreshTrayMenu();
      tray.on('click', () => showSettings());
      tray.on('double-click', () => showSettings());
      logLine('Tray created successfully');
    } catch (e) {
      logLine('createTray path failed:', e.message);
      try {
        const ico = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 });
        tray = new Tray(ico);
        tray.setToolTip('Voice Dictation — Press F8 to dictate');
        refreshTrayMenu();
        tray.on('click', () => showSettings());
        tray.on('double-click', () => showSettings());
      } catch (err2) {
        logLine('Fallback tray creation failed:', err2.message);
      }
    }
  }

  function registerHotkey() {
    try { globalShortcut.unregisterAll(); } catch (e) { }
    const requested = settings.hotkey || 'Control+Shift+V';
    const candidates = [requested, 'Control+Shift+V', 'Control+Alt+V', 'Control+Shift+Space', 'Alt+V', 'F8', 'F9'];
    const tried = new Set();
    let registered = '';

    for (const combo of candidates) {
      if (!combo || tried.has(combo)) continue;
      tried.add(combo);
      try {
        if (globalShortcut.register(combo, toggleDictation)) {
          registered = combo;
          logLine(`Global hotkey registered: ${combo}`);
          break;
        } else {
          logLine(`Global hotkey unavailable (taken): ${combo}`);
        }
      } catch (e) {
        logLine(`Global hotkey error for ${combo}:`, e.message);
      }
    }

    if (registered && registered !== 'Alt+V') {
      try { globalShortcut.register('Alt+V', toggleDictation); } catch (e) { /* optional */ }
    }

    hotkeyStatus = {
      requestedHotkey: requested,
      activeHotkey: registered,
      conflict: !!(registered && registered !== requested),
    };
    broadcastHotkeyStatus();
  }

  app.whenReady().then(async () => {
    try {
      logLine('App starting from:', process.execPath, isAutostartLaunch ? '(autostart)' : '(manual)');
      session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
        callback(true);
      });
      session.defaultSession.setPermissionCheckHandler(() => true);

      loadSettings();
      loadHistory();
      if (settings.autoStart && !isAutoStartEnabled()) setAutoStart(true);
      createTray();
      createFloatingPill();
      createSettingsWindow(!isAutostartLaunch);
      registerHotkey();
      if (settings.idleMode === false) {
        ensureRecognizer().catch((e) => logLine('Recognizer init failed:', e.message));
      } else {
        const st = getModelStatus(app.getPath('userData'), settings.modelType || 'sensevoice');
        appStatus = st.ready
          ? { engine: 'idle', error: '', modelSize: st.sizeMB, modelType: settings.modelType || 'sensevoice' }
          : { engine: 'needs-model', error: 'Speech model not downloaded', modelType: settings.modelType || 'sensevoice' };
        broadcastAppStatus();
        logLine('Idle mode active — recognizer will load on first hotkey press');
      }

      app.on('activate', () => {
        showSettings();
      });
    } catch (e) { logLine('app ready failed:', e.stack || e); }
  });

  app.on('window-all-closed', () => {
    // Keep background tray & floating pill running
  });

  app.on('before-quit', () => { app.isQuitting = true; });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (trayTimer) clearInterval(trayTimer); });
  app.on('quit', () => { logLine('app quit'); });

  ipcMain.on('settings-get', (event) => event.returnValue = settings);
  ipcMain.on('app-status-get', (event) => {
    event.returnValue = { ...appStatus, recognizerReady: !!recognizer };
  });
  ipcMain.on('hotkey-status-get', (event) => event.returnValue = hotkeyStatus);

  ipcMain.on('window-minimize', () => {
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.minimize();
  });
  ipcMain.on('window-maximize', () => {
    if (settingsWin && !settingsWin.isDestroyed()) {
      if (settingsWin.isMaximized()) settingsWin.unmaximize();
      else settingsWin.maximize();
    }
  });
  ipcMain.on('window-close', () => {
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.hide();
  });

  ipcMain.handle('model-get-status', async (event, reqModelType) => {
    try {
      const mt = reqModelType || settings.modelType || 'sensevoice';
      const st = getModelStatus(app.getPath('userData'), mt);
      return { ...st, recognizerReady: !!recognizer };
    } catch (e) {
      return { ready: false, error: e.message };
    }
  });

  ipcMain.on('model-start-download', async (event, reqModelType) => {
    const mt = reqModelType || settings.modelType || 'sensevoice';
    try {
      logLine('Model download requested from UI:', mt);
      await startModelDownload(app.getPath('userData'), (prog) => {
        if (settingsWin && !settingsWin.isDestroyed()) {
          settingsWin.webContents.send('model-download-progress', prog);
        }
      }, mt);
      logLine('Model download finished, reloading recognizer...');
      settings.modelType = mt;
      saveSettings();
      recognizer = null;
      recognizerPromise = null;
      await ensureRecognizer();
      broadcastAppStatus();
    } catch (err) {
      logLine('Model download failed:', err.message);
      if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.webContents.send('model-download-progress', {
          status: 'error',
          error: err.message
        });
      }
    }
  });

  ipcMain.on('model-cancel-download', () => {
    logLine('Model download cancelled from UI');
    cancelModelDownload();
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send('model-download-progress', {
        status: 'cancelled'
      });
    }
  });

  ipcMain.handle('settings-set', async (event, patch) => {
    settings = { ...settings, ...patch };
    saveSettings();
    if (patch.hotkey) registerHotkey();
    if (patch.autoStart !== undefined) setAutoStart(settings.autoStart);
    if (patch.showPill !== undefined && widgetWin && !widgetWin.isDestroyed()) {
      if (settings.showPill) widgetWin.show();
      else widgetWin.hide();
      refreshTrayMenu();
    }
    if (patch.language !== undefined || patch.modelType !== undefined) {
      recognizer = null;
      if (settings.idleMode === false) {
        ensureRecognizer().catch(() => { });
      } else {
        const st = getModelStatus(app.getPath('userData'), settings.modelType || 'sensevoice');
        appStatus = st.ready
          ? { engine: 'idle', error: '', modelSize: st.sizeMB, modelType: settings.modelType || 'sensevoice' }
          : { engine: 'needs-model', error: 'Speech model not downloaded', modelType: settings.modelType || 'sensevoice' };
        broadcastAppStatus();
      }
    }
    return settings;
  });
}
