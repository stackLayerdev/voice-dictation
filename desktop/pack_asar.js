const fs = require('fs');
const path = require('path');
const asar = require('./node_modules/@electron/asar');

const staging = path.join(__dirname, 'staging');
if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

const filesToCopy = [
  'main.js',
  'preload.js',
  'renderer.js',
  'model_manager.js',
  'text_processor.js',
  'index.html',
  'settings.html',
  'tray-icon.js',
  'icon.ico',
  'icon.png',
  'package.json',
  'paste-helper.exe'
];

for (const file of filesToCopy) {
  const src = path.join(__dirname, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(staging, file));
  }
}

// Copy Next.js static export (appui/out)
const nextOutSrc = path.join(__dirname, 'appui', 'out');
if (fs.existsSync(nextOutSrc)) {
  copyDirRecursive(nextOutSrc, path.join(staging, 'appui', 'out'));
}

// Copy sherpa modules
const stagingModules = path.join(staging, 'node_modules');
fs.mkdirSync(stagingModules, { recursive: true });

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

copyDirRecursive(
  path.join(__dirname, 'node_modules', 'sherpa-onnx-node'),
  path.join(stagingModules, 'sherpa-onnx-node')
);
copyDirRecursive(
  path.join(__dirname, 'node_modules', 'sherpa-onnx-win-x64'),
  path.join(stagingModules, 'sherpa-onnx-win-x64')
);

const destAsar = 'D:\\VoiceDictation-Live\\resources\\app.asar';
console.log('Packaging', staging, 'into', destAsar);

(async () => {
  await asar.createPackageWithOptions(staging, destAsar, {
    unpack: '**/*.{node,dll,exe}'
  });
  console.log('Successfully created app.asar with native unpack!');
  fs.rmSync(staging, { recursive: true, force: true });
})();
