import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function collectDeployFiles() {
  const includeRoots = [
    'package.json',
    'tsconfig.base.json',
    'packages',
    'backend',
    'apps/web',
    'apps/desktop/package.json'
  ];
  const files = [];

  function walk(abs, relPrefix) {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (['node_modules', 'data', 'dist', '.git', 'target'].includes(entry.name)) continue;
      if (entry.name === '.env') continue;
      const full = path.join(abs, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else {
        files.push({ rel, abs: full });
      }
    }
  }

  for (const item of includeRoots) {
    const abs = path.join(REPO_ROOT, item);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      walk(abs, item.replace(/\\/g, '/'));
    } else {
      files.push({ rel: item.replace(/\\/g, '/'), abs });
    }
  }
  return files;
}

async function main() {
  const argv = process.argv.slice(2);
  const spaceArg = argv.find((a) => a.startsWith('--space='))?.slice(8) ?? process.env.HF_SPACE;
  if (!spaceArg || !spaceArg.includes('/')) {
    console.error('Usage: node scripts/deploy-hf-space.mjs --space=HF_USERNAME/SPACE_NAME');
    process.exit(1);
  }
  const [owner, space] = spaceArg.split('/').map((s) => s.trim());

  const files = collectDeployFiles();
  const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'infrastructure', 'docker', 'Dockerfile.hf'));
  const spaceReadme = Buffer.from(
    `---\ntitle: VINXA LIVE\nemoji: 🎙️\ncolorFrom: blue\ncolorTo: indigo\nsdk: docker\napp_port: 7860\npinned: false\n---\n\n# VINXA LIVE\nAI Meeting Intelligence, Zoom-style WebRTC Video Calls, and EVIA Copilot.\n`,
    'utf8'
  );

  console.log(`Prepared ${files.length + 2} file(s) for Hugging Face Space '${owner}/${space}'.`);
  if (argv.includes('--dry-run')) {
    return;
  }

  const token = process.env.HF_TOKEN;
  if (!token) {
    console.error('Missing HF_TOKEN environment variable (create a Write token at https://huggingface.co/settings/tokens).');
    process.exit(2);
  }

  const operations = [
    {
      key: 'file',
      value: { content: spaceReadme.toString('base64'), path: 'README.md', encoding: 'base64' }
    },
    {
      key: 'file',
      value: { content: dockerfile.toString('base64'), path: 'Dockerfile', encoding: 'base64' }
    },
    ...files.map((f) => ({
      key: 'file',
      value: {
        content: fs.readFileSync(f.abs).toString('base64'),
        path: f.rel,
        encoding: 'base64'
      }
    }))
  ];

  const ndjson = [
    JSON.stringify({ key: 'header', value: { summary: 'Deploy VINXA LIVE full-stack Docker app' } }),
    ...operations.map((op) => JSON.stringify(op))
  ].join('\n');

  const res = await fetch(`https://huggingface.co/api/spaces/${encodeURIComponent(owner)}/${encodeURIComponent(space)}/commit/main`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-ndjson'
    },
    body: ndjson
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Hugging Face commit failed (${res.status}): ${text}`);
  }

  console.log(`Deployed to Hugging Face Space! Build logs & live app: https://huggingface.co/spaces/${owner}/${space}`);
  console.log(`Direct public URL (once Built): https://${owner.toLowerCase()}-${space.toLowerCase().replace(/[^a-z0-9-]/g, '-')}.hf.space/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
