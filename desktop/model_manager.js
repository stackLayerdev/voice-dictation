const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const MODEL_CATALOG = {
  sensevoice: {
    id: 'sensevoice',
    name: 'SenseVoice Small (Int8)',
    subdir: 'sensevoice-onnx',
    files: [
      {
        name: 'tokens.txt',
        sizeBytes: 315894,
        urls: [
          'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
          'https://www.modelscope.cn/models/k2-fsa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master/tokens.txt'
        ]
      },
      {
        name: 'model.int8.onnx',
        sizeBytes: 239233841,
        urls: [
          'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
          'https://www.modelscope.cn/models/k2-fsa/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master/model.int8.onnx'
        ]
      }
    ]
  },
  'whisper-base-en': {
    id: 'whisper-base-en',
    name: 'Whisper Base.en (Int8)',
    subdir: 'whisper-base-en',
    files: [
      {
        name: 'base.en-tokens.txt',
        sizeBytes: 836000,
        urls: [
          'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/main/base.en-tokens.txt',
          'https://www.modelscope.cn/models/k2-fsa/sherpa-onnx-whisper-base.en/resolve/master/base.en-tokens.txt'
        ]
      },
      {
        name: 'base.en-encoder.int8.onnx',
        sizeBytes: 30500000,
        urls: [
          'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/main/base.en-encoder.int8.onnx',
          'https://www.modelscope.cn/models/k2-fsa/sherpa-onnx-whisper-base.en/resolve/master/base.en-encoder.int8.onnx'
        ]
      },
      {
        name: 'base.en-decoder.int8.onnx',
        sizeBytes: 80500000,
        urls: [
          'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/main/base.en-decoder.int8.onnx',
          'https://www.modelscope.cn/models/k2-fsa/sherpa-onnx-whisper-base.en/resolve/master/base.en-decoder.int8.onnx'
        ]
      }
    ]
  }
};

const MODEL_FILES = MODEL_CATALOG.sensevoice.files;

function getSearchPaths(appDataDir) {
  const list = [];
  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (appDataDir) {
    list.push(path.join(appDataDir, 'models', 'sensevoice-onnx'));
    list.push(path.join(appDataDir, 'models'));
  }
  if (process.env.DSH_SPEECH_MODEL_DIR) {
    list.push(process.env.DSH_SPEECH_MODEL_DIR);
  }
  if (home) {
    list.push(path.join(home, '.dsh', 'speech-to-text', 'sensevoice', 'models', 'sensevoice-onnx'));
    list.push(path.join(home, '.dsh', 'speech-to-text', 'sensevoice', 'models'));
    list.push(path.join(home, '.dsh', 'speech-to-text', 'sensevoice'));
  }
  list.push(path.join(__dirname, 'models', 'sensevoice-onnx'));
  list.push(path.join(__dirname, 'models'));
  return list;
}

function checkModelFiles(searchDir) {
  if (!fs.existsSync(searchDir)) return null;
  const candidates = [
    {
      model: path.join(searchDir, 'model.int8.onnx'),
      tokens: path.join(searchDir, 'tokens.txt'),
      vad: path.join(searchDir, 'silero_vad.onnx')
    },
    {
      model: path.join(searchDir, 'models', 'model.int8.onnx'),
      tokens: path.join(searchDir, 'models', 'tokens.txt'),
      vad: path.join(searchDir, 'models', 'silero_vad.onnx')
    },
    {
      model: path.join(searchDir, 'models', 'sensevoice-onnx', 'model.int8.onnx'),
      tokens: path.join(searchDir, 'models', 'sensevoice-onnx', 'tokens.txt'),
      vad: path.join(searchDir, 'models', 'silero', 'silero_vad.onnx')
    },
    {
      model: path.join(searchDir, 'sensevoice-onnx', 'model.int8.onnx'),
      tokens: path.join(searchDir, 'sensevoice-onnx', 'tokens.txt'),
      vad: path.join(searchDir, 'silero', 'silero_vad.onnx')
    }
  ];

  for (const c of candidates) {
    if (fs.existsSync(c.model) && fs.existsSync(c.tokens)) {
      const stats = fs.statSync(c.model);
      if (stats.size > 50 * 1024 * 1024) {
        return {
          model: c.model,
          tokens: c.tokens,
          vad: fs.existsSync(c.vad) ? c.vad : null,
          sizeMB: (stats.size / (1024 * 1024)).toFixed(1)
        };
      }
    }
  }
  return null;
}

function getModelStatus(appDataDir, modelType = 'sensevoice') {
  if (modelType === 'whisper-base-en') {
    const dir = path.join(appDataDir || '', 'models', 'whisper-base-en');
    const encoder = path.join(dir, 'base.en-encoder.int8.onnx');
    const decoder = path.join(dir, 'base.en-decoder.int8.onnx');
    const tokens = path.join(dir, 'base.en-tokens.txt');
    if (fs.existsSync(encoder) && fs.existsSync(decoder) && fs.existsSync(tokens)) {
      const totalBytes = fs.statSync(encoder).size + fs.statSync(decoder).size;
      if (totalBytes > 40 * 1024 * 1024) {
        return {
          ready: true,
          modelType: 'whisper-base-en',
          encoderPath: encoder,
          decoderPath: decoder,
          tokensPath: tokens,
          sizeMB: (totalBytes / (1024 * 1024)).toFixed(1),
          directory: dir
        };
      }
    }
    return {
      ready: false,
      modelType: 'whisper-base-en',
      encoderPath: null,
      decoderPath: null,
      tokensPath: null,
      sizeMB: '0',
      directory: dir
    };
  }

  const paths = getSearchPaths(appDataDir);
  for (const p of paths) {
    const found = checkModelFiles(p);
    if (found) {
      return {
        ready: true,
        modelType: 'sensevoice',
        modelPath: found.model,
        tokensPath: found.tokens,
        vadPath: found.vad,
        sizeMB: found.sizeMB,
        directory: path.dirname(found.model)
      };
    }
  }
  return {
    ready: false,
    modelType: 'sensevoice',
    modelPath: null,
    tokensPath: null,
    vadPath: null,
    sizeMB: '0',
    directory: path.join(appDataDir || '', 'models', 'sensevoice-onnx')
  };
}

let activeDownload = null;

function downloadFileWithRedirect(url, destPath, expectedBytes, onProgress, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    if (maxRedirects <= 0) return reject(new Error('Too many redirects'));

    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;

    const req = client.get(url, { headers: { 'User-Agent': 'VoiceDictation-App/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolve(downloadFileWithRedirect(nextUrl, destPath, expectedBytes, onProgress, maxRedirects - 1));
      }

      if (res.statusCode !== 200) {
        return reject(new Error(`Server returned HTTP ${res.statusCode}`));
      }

      const total = parseInt(res.headers['content-length'] || expectedBytes || 0, 10);
      let downloaded = 0;
      let lastTime = Date.now();
      let lastBytes = 0;
      let speedMBs = '0.0';

      const tmpPath = destPath + '.tmp';
      const fileStream = fs.createWriteStream(tmpPath);

      res.on('data', (chunk) => {
        downloaded += chunk.length;
        fileStream.write(chunk);

        const now = Date.now();
        if (now - lastTime >= 400) {
          const deltaBytes = downloaded - lastBytes;
          const deltaSec = (now - lastTime) / 1000;
          speedMBs = (deltaBytes / (1024 * 1024 * deltaSec)).toFixed(1);
          lastTime = now;
          lastBytes = downloaded;

          if (typeof onProgress === 'function') {
            const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 50;
            onProgress({
              downloadedBytes: downloaded,
              totalBytes: total,
              percent,
              downloadedMB: (downloaded / (1024 * 1024)).toFixed(1),
              totalMB: (total / (1024 * 1024)).toFixed(1),
              speed: `${speedMBs} MB/s`
            });
          }
        }
      });

      res.on('end', () => {
        fileStream.end(() => {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            fs.renameSync(tmpPath, destPath);
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });

      res.on('error', (err) => {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
        reject(err);
      });
    });

    req.on('error', (err) => reject(err));
    activeDownload = { req };
  });
}

async function startModelDownload(appDataDir, onProgress, modelType = 'sensevoice') {
  const spec = MODEL_CATALOG[modelType] || MODEL_CATALOG.sensevoice;
  const targetDir = path.join(appDataDir, 'models', spec.subdir);
  if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

  const totalExpectedBytes = spec.files.reduce((a, b) => a + b.sizeBytes, 0);
  let overallDownloaded = 0;

  for (let i = 0; i < spec.files.length; i++) {
    const item = spec.files[i];
    const dest = path.join(targetDir, item.name);

    if (fs.existsSync(dest) && fs.statSync(dest).size > (item.sizeBytes * 0.9)) {
      overallDownloaded += item.sizeBytes;
      continue;
    }

    if (onProgress) {
      onProgress({
        status: 'downloading',
        file: item.name,
        fileIndex: i + 1,
        totalFiles: MODEL_FILES.length,
        percent: Math.round((overallDownloaded / totalExpectedBytes) * 100),
        downloadedMB: (overallDownloaded / (1024 * 1024)).toFixed(1),
        totalMB: (totalExpectedBytes / (1024 * 1024)).toFixed(1),
        speed: 'Connecting...'
      });
    }

    let success = false;
    let lastError = null;

    for (const url of item.urls) {
      try {
        await downloadFileWithRedirect(url, dest, item.sizeBytes, (fileProg) => {
          const currentOverall = overallDownloaded + fileProg.downloadedBytes;
          const overallPct = Math.min(99, Math.round((currentOverall / totalExpectedBytes) * 100));
          if (onProgress) {
            onProgress({
              status: 'downloading',
              file: item.name,
              fileIndex: i + 1,
              totalFiles: MODEL_FILES.length,
              percent: overallPct,
              downloadedMB: (currentOverall / (1024 * 1024)).toFixed(1),
              totalMB: (totalExpectedBytes / (1024 * 1024)).toFixed(1),
              speed: fileProg.speed
            });
          }
        });
        overallDownloaded += item.sizeBytes;
        success = true;
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (!success) {
      throw new Error(`Failed to download ${item.name}: ${lastError ? lastError.message : 'Unknown network error'}`);
    }
  }

  activeDownload = null;
  const finalStatus = getModelStatus(appDataDir);
  if (onProgress) {
    onProgress({
      status: 'completed',
      percent: 100,
      downloadedMB: finalStatus.sizeMB,
      totalMB: finalStatus.sizeMB,
      speed: 'Done'
    });
  }
  return finalStatus;
}

function cancelModelDownload() {
  if (activeDownload && activeDownload.req) {
    try {
      activeDownload.req.destroy();
    } catch (e) {}
    activeDownload = null;
  }
}

module.exports = {
  MODEL_CATALOG,
  getModelStatus,
  startModelDownload,
  cancelModelDownload
};
