import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST = path.join(REPO_ROOT, 'apps', 'web', 'dist');
const DESKTOP_DIR = path.join(REPO_ROOT, 'apps', 'desktop');
const CS_SOURCE = path.join(DESKTOP_DIR, 'src-win', 'VinxaDesktopHost.cs');
const INSTALLER_SOURCE = path.join(DESKTOP_DIR, 'src-win', 'VinxaInstaller.cs');
const ICON_PATH = path.join(DESKTOP_DIR, 'src-tauri', 'icons', 'icon.ico');
const RELEASE_DIR = path.join(DESKTOP_DIR, 'release');
const OUT_EXE = path.join(RELEASE_DIR, 'VINXA LIVE.exe');
const ROOT_EXE = path.join(REPO_ROOT, 'VINXA LIVE.exe');
const OUT_SETUP = path.join(RELEASE_DIR, 'VINXA LIVE Setup.exe');
const ROOT_SETUP = path.join(REPO_ROOT, 'VINXA LIVE Setup.exe');

if (process.platform !== 'win32') {
  console.error('build-windows-exe.mjs requires Windows (.NET Framework csc.exe).');
  process.exit(1);
}

const cscCandidates = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'
];
const cscPath = cscCandidates.find((p) => fs.existsSync(p));
if (!cscPath) {
  console.error('Microsoft .NET Framework csc.exe not found.');
  process.exit(1);
}

const apiUrl = process.env.VITE_API_URL || 'https://vinxa-live-api.onrender.com';
console.log(`Building desktop web bundle pointing to API: ${apiUrl}`);
execSync('npm --workspace=@vinxa/shared-types run build && npm --workspace=@vinxa/web run build', {
  cwd: REPO_ROOT,
  env: { ...process.env, VITE_API_URL: apiUrl },
  stdio: 'inherit'
});

if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
  console.error('Web dist missing after build.');
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vinxa-win-build-'));
const zipPath = path.join(tmpDir, 'web.zip');

try {
  execSync(
    `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${WEB_DIST}', '${zipPath}')"`,
    { stdio: 'inherit' }
  );

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const refAssemblies = [
    'System.dll',
    'System.Drawing.dll',
    'System.Windows.Forms.dll',
    'System.IO.Compression.dll',
    'System.IO.Compression.FileSystem.dll'
  ]
    .map((r) => `/r:${r}`)
    .join(' ');

  const iconFlag = fs.existsSync(ICON_PATH) ? `/win32icon:"${ICON_PATH}"` : '';
  const cmd = `"${cscPath}" /nologo /target:winexe /optimize+ ${refAssemblies} ${iconFlag} /resource:"${zipPath}" /out:"${OUT_EXE}" "${CS_SOURCE}"`;

  console.log('Compiling VINXA LIVE.exe...');
  execSync(cmd, { stdio: 'inherit' });
  fs.copyFileSync(OUT_EXE, ROOT_EXE);
  console.log(`EXE_READY: ${OUT_EXE}`);
  console.log(`ROOT_EXE_READY: ${ROOT_EXE}`);

  if (fs.existsSync(INSTALLER_SOURCE)) {
    const setupRefs = [
      'System.dll',
      'System.Drawing.dll',
      'System.Windows.Forms.dll'
    ]
      .map((r) => `/r:${r}`)
      .join(' ');
    const iconRes = fs.existsSync(ICON_PATH) ? `/resource:"${ICON_PATH}"` : '';
    const setupCmd = `"${cscPath}" /nologo /target:winexe /optimize+ ${setupRefs} ${iconFlag} /resource:"${OUT_EXE}" ${iconRes} /out:"${OUT_SETUP}" "${INSTALLER_SOURCE}"`;
    console.log('Compiling VINXA LIVE Setup.exe (Windows Installer)...');
    execSync(setupCmd, { stdio: 'inherit' });
    fs.copyFileSync(OUT_SETUP, ROOT_SETUP);
    console.log(`SETUP_READY: ${OUT_SETUP}`);
    console.log(`ROOT_SETUP_READY: ${ROOT_SETUP}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
