import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MOBILE_DIR = path.join(REPO_ROOT, 'apps', 'mobile');
const ANDROID_DIR = path.join(MOBILE_DIR, 'android');
const RELEASE_DIR = path.join(MOBILE_DIR, 'release');

function findJavaHome() {
  const userJdksRoot = process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.jdks') : '';
  const discoveredJdks =
    userJdksRoot && fs.existsSync(userJdksRoot)
      ? fs
          .readdirSync(userJdksRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => path.join(userJdksRoot, d.name))
      : [];

  const candidates = [
    ...discoveredJdks,
    process.env.JAVA_HOME,
    'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.5.11-hotspot',
    'C:\\Program Files\\Java\\jdk-21',
    'C:\\Program Files\\Java\\jdk-17',
    'C:\\Program Files\\Android\\Android Studio\\jbr'
  ].filter(Boolean);

  for (const dir of candidates) {
    const javaExe = path.join(dir, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(javaExe)) {
      const releaseFile = path.join(dir, 'release');
      if (fs.existsSync(releaseFile)) {
        const rel = fs.readFileSync(releaseFile, 'utf8');
        if (/JAVA_VERSION="(25|26)\./.test(rel)) continue;
      }
      return dir;
    }
  }
  return process.env.JAVA_HOME || '';
}

function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '',
    process.env.HOME ? path.join(process.env.HOME, 'Android', 'Sdk') : ''
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return '';
}

const javaHome = findJavaHome();
const sdkDir = findAndroidSdk();
if (!sdkDir) {
  console.error('Android SDK not found. Set ANDROID_HOME or install Android Studio SDK.');
  process.exit(1);
}

const localPropsPath = path.join(ANDROID_DIR, 'local.properties');
if (!fs.existsSync(localPropsPath)) {
  const escapedSdk = sdkDir.replace(/\\/g, '\\\\');
  fs.writeFileSync(localPropsPath, `sdk.dir=${escapedSdk}\n`, 'utf8');
}

const gradleCmd = process.platform === 'win32' ? 'gradlew.bat assembleDebug' : './gradlew assembleDebug';
console.log(`Building Android APK using SDK=${sdkDir}${javaHome ? ` JAVA_HOME=${javaHome}` : ''}...`);

execSync(gradleCmd, {
  cwd: ANDROID_DIR,
  env: {
    ...process.env,
    ...(javaHome ? { JAVA_HOME: javaHome } : {}),
    ANDROID_HOME: sdkDir,
    ANDROID_SDK_ROOT: sdkDir
  },
  stdio: 'inherit'
});

const builtApk = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
if (!fs.existsSync(builtApk)) {
  console.error(`Expected APK missing at ${builtApk}`);
  process.exit(1);
}

fs.mkdirSync(RELEASE_DIR, { recursive: true });
const outApk = path.join(RELEASE_DIR, 'vinxa-live.apk');
fs.copyFileSync(builtApk, outApk);
console.log(`APK_READY: ${outApk}`);
