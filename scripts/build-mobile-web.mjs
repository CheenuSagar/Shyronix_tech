import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MOBILE_DIR = path.join(REPO_ROOT, 'apps', 'mobile');
const apiUrl = process.env.VITE_API_URL || 'https://vinxa-live-api.onrender.com';

console.log(`Building mobile web bundle pointing to API: ${apiUrl}`);
execSync('npm --workspace=@vinxa/shared-types run build && npm --workspace=@vinxa/web run build', {
  cwd: REPO_ROOT,
  env: { ...process.env, VITE_API_URL: apiUrl },
  stdio: 'inherit'
});

console.log('Syncing built web assets to Capacitor Android project...');
execSync('npx cap sync android', {
  cwd: MOBILE_DIR,
  stdio: 'inherit'
});

console.log('Restoring default relative-API web dist for local/E2E/Docker serving...');
execSync('npm --workspace=@vinxa/web run build', {
  cwd: REPO_ROOT,
  env: { ...process.env, VITE_API_URL: '' },
  stdio: 'inherit'
});
