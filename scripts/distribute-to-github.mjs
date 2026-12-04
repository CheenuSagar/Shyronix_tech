import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OWNER = 'CheenuSagar';
const DEFAULT_REPO = 'Shyronix_tech';

function resolveRepoTarget(argv) {
  const repoArg = argv.find((a) => a.startsWith('--repo='))?.slice(7) ?? process.env.GITHUB_REPO;
  if (repoArg && repoArg.includes('/')) {
    const [owner, repo] = repoArg.split('/');
    return { owner: owner.trim(), repo: repo.trim() };
  }
  return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
}

const BRANCH_RULES = [
  {
    branch: 'Aryan-Mittal',
    title: 'feat(core): workspace foundation, shared types, auth, RBAC, SQLite migrations, REST & WS gateway',
    match: (rel) =>
      [
        '.gitignore',
        '.env.example',
        'package.json',
        'package-lock.json',
        'tsconfig.base.json',
        'eslint.config.mjs',
        'backend/package.json',
        'backend/app/appFactory.ts',
        'backend/app/server.ts',
        'backend/app/services/authService.ts',
        'backend/app/services/auditService.ts',
        'backend/tests/auth-tenant.test.ts'
      ].includes(rel) ||
      rel.startsWith('packages/shared-types/') ||
      rel.startsWith('backend/migrations/') ||
      rel.startsWith('backend/app/core/') ||
      rel.startsWith('backend/app/models/') ||
      rel.startsWith('backend/app/schemas/') ||
      rel.startsWith('backend/app/security/') ||
      rel.startsWith('backend/app/api/')
  },
  {
    branch: 'Cheenu-Sagar',
    title: 'feat(speech-ai): WAV codec, diarization, PII redaction, Indian dates, EVIA RAG, conflicts & retention',
    match: (rel) =>
      [
        'backend/app/services/meetingService.ts',
        'backend/app/services/enterpriseService.ts',
        'backend/app/services/pdfExporter.ts',
        'backend/tests/meeting-recording-speech.test.ts',
        'backend/tests/evia-enterprise-benchmark.test.ts'
      ].includes(rel) ||
      rel.startsWith('backend/app/recording/') ||
      rel.startsWith('backend/app/speech/') ||
      rel.startsWith('backend/app/ai/') ||
      rel.startsWith('backend/app/workers/') ||
      rel.startsWith('backend/scripts/') ||
      rel.startsWith('backend/tests/fixtures/')
  },
  {
    branch: 'Khushi-Kumari',
    title: 'feat(web): Light theme Command Centre, Big Screen Call, Offline Notes, Native Share & Logo UI',
    match: (rel) => rel.startsWith('packages/ui/') || rel.startsWith('apps/web/')
  },
  {
    branch: 'Sadique',
    title: 'feat(desktop-infra): Tauri v2 companion, offline sync, Docker/CI, Playwright E2E & documentation',
    match: (rel) =>
      ['README.md', 'docker-compose.yml', 'render.yaml'].includes(rel) ||
      rel.startsWith('apps/desktop/') ||
      rel.startsWith('infrastructure/') ||
      (rel.startsWith('scripts/') &&
        rel !== 'scripts/build-mobile-web.mjs' &&
        rel !== 'scripts/build-android-apk.mjs') ||
      rel.startsWith('docs/')
  },
  {
    branch: 'Rohit',
    title: 'feat(mobile): Android Capacitor app, notch insets, native speech/foreground service, share sheet & branding',
    match: (rel) =>
      rel.startsWith('apps/mobile/') ||
      rel === 'scripts/build-mobile-web.mjs' ||
      rel === 'scripts/build-android-apk.mjs' ||
      rel === '.github/workflows/build-android.yml'
  }
];

function collectFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'data', 'dist', '.git', 'target', '.gradle', 'build', 'release', 'captures'].includes(entry.name)) {
      continue;
    }
    if (
      entry.name === '.env' ||
      entry.name === 'local.properties' ||
      entry.name.endsWith('.apk') ||
      entry.name.endsWith('.aab') ||
      entry.name.endsWith('.exe') ||
      entry.name.endsWith('.msi')
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, base));
    } else {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function partitionFiles() {
  const allFiles = collectFiles(REPO_ROOT);
  const buckets = Object.fromEntries(BRANCH_RULES.map((r) => [r.branch, []]));
  const unassigned = [];
  const duplicates = [];

  for (const rel of allFiles) {
    const matched = BRANCH_RULES.filter((r) => r.match(rel));
    if (matched.length === 0) {
      unassigned.push(rel);
    } else if (matched.length > 1) {
      duplicates.push({ file: rel, branches: matched.map((m) => m.branch) });
    } else {
      buckets[matched[0].branch].push(rel);
    }
  }

  return { allFiles, buckets, unassigned, duplicates };
}

async function ghApi(target, endpoint, token, opts = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const res = await fetch(`https://api.github.com/repos/${target.owner}/${target.repo}${endpoint}`, {
        method: opts.method ?? 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(opts.body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(opts.body ? { body: JSON.stringify(opts.body) } : {})
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) {
        throw new Error(`GitHub API ${opts.method ?? 'GET'} ${endpoint} failed (${res.status}): ${JSON.stringify(data)}`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      const isHttpError = err instanceof Error && err.message.startsWith('GitHub API ');
      if (isHttpError || attempt === 4) throw err;
      await new Promise((r) => setTimeout(r, attempt * 600));
    }
  }
  throw lastErr;
}

async function ensureMainInitialized(target, token) {
  try {
    return await ghApi(target, '/git/ref/heads/main', token);
  } catch {
    console.log("Empty repository detected — initializing 'main' branch with starter README.md...");
    await ghApi(target, '/contents/README.md', token, {
      method: 'PUT',
      body: {
        message: 'chore: initialize main branch',
        content: Buffer.from('# Shyronix_tech\n', 'utf8').toString('base64'),
        branch: 'main'
      }
    });
    return ghApi(target, '/git/ref/heads/main', token);
  }
}

async function ensureBranchFromMain(target, branch, token) {
  const mainRef = await ensureMainInitialized(target, token);
  try {
    return await ghApi(target, `/git/ref/heads/${encodeURIComponent(branch)}`, token);
  } catch {
    const created = await ghApi(target, '/git/refs', token, {
      method: 'POST',
      body: { ref: `refs/heads/${branch}`, sha: mainRef.object.sha }
    });
    console.log(`Created branch '${branch}' from main (${mainRef.object.sha.slice(0, 7)})`);
    return created;
  }
}

async function pushBranchFiles(target, branch, commitMessage, files, token) {
  const ref = await ensureBranchFromMain(target, branch, token);
  const parentSha = ref.object.sha;
  const parentCommit = await ghApi(target, `/git/commits/${parentSha}`, token);
  const baseTreeSha = parentCommit.tree.sha;

  const treeItems = [];
  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel);
    const contentBuf = fs.readFileSync(abs);
    const blob = await ghApi(target, '/git/blobs', token, {
      method: 'POST',
      body: { content: contentBuf.toString('base64'), encoding: 'base64' }
    });
    treeItems.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const newTree = await ghApi(target, '/git/trees', token, {
    method: 'POST',
    body: { base_tree: baseTreeSha, tree: treeItems }
  });

  const newCommit = await ghApi(target, '/git/commits', token, {
    method: 'POST',
    body: { message: commitMessage, tree: newTree.sha, parents: [parentSha] }
  });

  await ghApi(target, `/git/refs/heads/${encodeURIComponent(branch)}`, token, {
    method: 'PATCH',
    body: { sha: newCommit.sha, force: false }
  });

  console.log(`Pushed ${files.length} file(s) to branch '${branch}' (${newCommit.sha.slice(0, 7)})`);
}

async function createAndMergePr(target, branch, title, token) {
  let prNumber;
  const openPrs = await ghApi(
    target,
    `/pulls?state=open&head=${encodeURIComponent(`${target.owner}:${branch}`)}&base=main`,
    token
  );
  if (Array.isArray(openPrs) && openPrs.length > 0) {
    prNumber = openPrs[0].number;
  } else {
    const pr = await ghApi(target, '/pulls', token, {
      method: 'POST',
      body: {
        title,
        head: branch,
        base: 'main',
        body: `Automated modular integration for **${branch}** as defined in \`docs/BRANCH_PLAN.md\`.`
      }
    });
    prNumber = pr.number;
  }

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await ghApi(target, `/pulls/${prNumber}/merge`, token, {
        method: 'PUT',
        body: { commit_title: `${title} (#${prNumber})`, merge_method: 'merge' }
      });
      console.log(`Merged PR #${prNumber} (${branch} -> main)`);
      return;
    } catch (err) {
      if (attempt === 4) throw err;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const target = resolveRepoTarget(argv);
  const { allFiles, buckets, unassigned, duplicates } = partitionFiles();

  console.log(`Target repository: ${target.owner}/${target.repo}`);
  console.log(`Total tracked files: ${allFiles.length}`);
  for (const rule of BRANCH_RULES) {
    console.log(`  - ${rule.branch}: ${buckets[rule.branch].length} file(s)`);
  }
  if (unassigned.length > 0) {
    console.error('Unassigned files:', unassigned);
    process.exit(1);
  }
  if (duplicates.length > 0) {
    console.error('Overlapping files:', duplicates);
    process.exit(1);
  }
  console.log('Verification OK: 100% file coverage, 0 overlaps, 0 unassigned files.');

  if (!args.has('--push') && !args.has('--merge')) {
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('Missing GITHUB_TOKEN environment variable (PAT with repo scope required for --push / --merge).');
    process.exit(2);
  }

  if (args.has('--push')) {
    for (const rule of BRANCH_RULES) {
      await pushBranchFiles(target, rule.branch, rule.title, buckets[rule.branch], token);
    }
  }

  if (args.has('--merge')) {
    for (const rule of BRANCH_RULES) {
      await createAndMergePr(target, rule.branch, rule.title, token);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
