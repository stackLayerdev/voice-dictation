const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const appDataDir = path.join(process.env.APPDATA, 'voice-dictation-desktop');
if (!fs.existsSync(appDataDir)) fs.mkdirSync(appDataDir, { recursive: true });
const iconDest = path.join(appDataDir, 'app.ico');
const localIcon = path.resolve(__dirname, 'icon.ico');
fs.copyFileSync(localIcon, iconDest);

const targetExe = 'D:\\VoiceDictation-Live\\voice-dictation.exe';
const targetDir = 'D:\\VoiceDictation-Live';
const targetIcon = path.join(targetDir, 'voice-dictation.ico');

// Copy icon next to live exe
try {
  fs.copyFileSync(localIcon, targetIcon);
} catch (e) {}

// Stamp exe icon using rcedit if available
const rceditPath = 'C:\\Users\\Atina\\AppData\\Local\\electron-builder\\Cache\\winCodeSign\\winCodeSign-2.6.0\\rcedit-x64.exe';
if (fs.existsSync(rceditPath) && fs.existsSync(targetExe)) {
  try {
    cp.execFileSync(rceditPath, [
      targetExe,
      '--set-icon', localIcon,
      '--set-version-string', 'FileDescription', 'Voice Dictation',
      '--set-version-string', 'ProductName', 'Voice Dictation'
    ]);
    console.log('Successfully stamped icon into', targetExe);
  } catch (err) {
    console.warn('rcedit warning:', err.message);
  }
}

const startMenuProgramsDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const startMenuFolder = path.join(startMenuProgramsDir, 'Voice Dictation');
if (!fs.existsSync(startMenuFolder)) fs.mkdirSync(startMenuFolder, { recursive: true });

const desktopDir = path.join(process.env.USERPROFILE, 'Desktop');
const startupDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
if (!fs.existsSync(startupDir)) fs.mkdirSync(startupDir, { recursive: true });

const vbsLines = [
  'Set ws = CreateObject("WScript.Shell")',
  // 1. Direct Start Menu root
  'Set s1 = ws.CreateShortcut("' + path.join(startMenuProgramsDir, 'Voice Dictation.lnk') + '")',
  's1.TargetPath = "' + targetExe + '"',
  's1.WorkingDirectory = "' + targetDir + '"',
  's1.IconLocation = "' + targetIcon + ',0"',
  's1.Description = "Voice Dictation Speech-to-Text"',
  's1.Save',
  // 2. Start Menu subfolder
  'Set s1f = ws.CreateShortcut("' + path.join(startMenuFolder, 'Voice Dictation.lnk') + '")',
  's1f.TargetPath = "' + targetExe + '"',
  's1f.WorkingDirectory = "' + targetDir + '"',
  's1f.IconLocation = "' + targetIcon + ',0"',
  's1f.Description = "Voice Dictation Speech-to-Text"',
  's1f.Save',
  // 3. Desktop shortcut
  'Set s2 = ws.CreateShortcut("' + path.join(desktopDir, 'Voice Dictation.lnk') + '")',
  's2.TargetPath = "' + targetExe + '"',
  's2.WorkingDirectory = "' + targetDir + '"',
  's2.IconLocation = "' + targetIcon + ',0"',
  's2.Description = "Voice Dictation Speech-to-Text"',
  's2.Save',
  // 4. Windows Startup folder
  'Set s3 = ws.CreateShortcut("' + path.join(startupDir, 'Voice Dictation.lnk') + '")',
  's3.TargetPath = "' + targetExe + '"',
  's3.Arguments = "--autostart"',
  's3.WorkingDirectory = "' + targetDir + '"',
  's3.IconLocation = "' + targetIcon + ',0"',
  's3.Description = "Voice Dictation Background Speech-to-Text Service"',
  's3.Save'
];

const vbsFile = path.resolve(__dirname, 'temp_sc.vbs');
fs.writeFileSync(vbsFile, vbsLines.join('\r\n'));
cp.execSync('cscript //nologo "' + vbsFile + '"');
if (fs.existsSync(vbsFile)) fs.unlinkSync(vbsFile);
console.log('Shortcuts created everywhere successfully!');

// Trigger Windows shell icon cache refresh
try {
  cp.execSync('ie4uinit.exe -show', { stdio: 'ignore' });
} catch (e) {}
