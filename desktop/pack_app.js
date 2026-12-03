const path = require('path');
const fs = require('fs');
const asar = require('./node_modules/@electron/asar');

const staging = path.resolve(__dirname, 'staging');
if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

// Copy essential app files
const rootFiles = [
  'main.js',
  'preload.js',
  'renderer.js',
  'model_manager.js',
  'text_processor.js',
  'index.html',
  'settings.html',
  'tray-icon.js',
  'package.json',
  'icon.ico',
  'icon.png',
  'paste-helper.exe'
];

for (const f of rootFiles) {
  const src = path.resolve(__dirname, f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(staging, f));
  }
}

// Copy Next.js static export (appui/out)
const nextOutSrc = path.resolve(__dirname, 'appui', 'out');
if (fs.existsSync(nextOutSrc)) {
  fs.cpSync(nextOutSrc, path.join(staging, 'appui', 'out'), { recursive: true });
}

// Copy runtime dependencies
const nmStaging = path.join(staging, 'node_modules');
fs.mkdirSync(nmStaging, { recursive: true });

const runtimeDeps = ['sherpa-onnx-node', 'sherpa-onnx-win-x64'];
for (const dep of runtimeDeps) {
  const srcDep = path.resolve(__dirname, 'node_modules', dep);
  const destDep = path.join(nmStaging, dep);
  if (fs.existsSync(srcDep)) {
    fs.cpSync(srcDep, destDep, { recursive: true });
  }
}

const destAsar = 'D:\\VoiceDictation-Live\\resources\\app.asar';

console.log('Packing staging directory to:', destAsar);
asar.createPackageWithOptions(staging, destAsar, { unpack: 'paste-helper.exe' })
  .then(() => {
    console.log('Successfully created app.asar!');
    fs.rmSync(staging, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((err) => {
    console.error('Failed to pack asar:', err);
    process.exit(1);
  });
