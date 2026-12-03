import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const webDist = path.join(REPO_ROOT, 'apps', 'web', 'dist', 'index.html');
const tauriDir = path.join(REPO_ROOT, 'apps', 'desktop', 'src-tauri');

if (!fs.existsSync(webDist)) {
  console.error('Web production bundle missing. Run `npm run build` first.');
  process.exit(1);
}

try {
  execSync('cargo --version', { stdio: 'pipe' });
} catch {
  console.error(
    'Desktop native build requires Rust/Cargo + Tauri CLI (`cargo install tauri-cli`), which are not installed on this host.'
  );
  process.exit(2);
}

execSync('cargo tauri build', { cwd: tauriDir, stdio: 'inherit' });
