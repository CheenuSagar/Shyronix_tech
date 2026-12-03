import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { createVinxaApp } from '../backend/app/appFactory.ts';
import { generateMultiSpeakerWav } from '../backend/app/speech/wavCodec.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vinxa-e2e-'));
  const wavFixturePath = path.join(tmpDir, 'e2e-two-speaker.wav');
  fs.writeFileSync(
    wavFixturePath,
    generateMultiSpeakerWav([
      { speaker: 'Speaker 1', durationMs: 1600, frequencyHz: 140 },
      { speaker: 'Speaker 2', durationMs: 1600, frequencyHz: 245 }
    ])
  );

  // 1. Serve built web production bundle via Vite preview first so we know its exact origin
  const previewServer = await preview({
    root: path.join(REPO_ROOT, 'apps', 'web'),
    preview: { host: '127.0.0.1', port: 0 },
    configFile: path.join(REPO_ROOT, 'apps', 'web', 'vite.config.ts')
  });
  const webUrl = previewServer.resolvedUrls.local[0];
  const webOrigin = new URL(webUrl).origin;

  // 2. Start real backend on ephemeral port allowing the preview origin
  const backend = createVinxaApp({
    databasePath: path.join(tmpDir, 'e2e.db'),
    recordingsDir: path.join(tmpDir, 'recordings'),
    frontendOrigin: webOrigin,
    port: 0,
    rateLimitMaxRequests: 1000
  });
  await new Promise((resolve) => backend.server.listen(0, '127.0.0.1', resolve));
  const backendPort = backend.server.address().port;
  const backendUrl = `http://127.0.0.1:${backendPort}`;

  // Pick available installed browser channel (Edge or Chrome on Windows)
  const exePath = fs.existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

  const browser = await chromium.launch({
    executablePath: exePath,
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  });

  try {
    const context = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const page = await context.newPage();

    // Inject API base URL + fake audio/video MediaStream when headless lacks physical audio/camera hardware
    await page.addInitScript((apiBase) => {
      window.__VINXA_API_URL__ = apiBase;
      if (!navigator.mediaDevices) navigator.mediaDevices = {};
      navigator.mediaDevices.getUserMedia = async (constraints = { audio: true }) => {
        const stream = new MediaStream();
        if (constraints.audio) {
          const ctx = new AudioContext();
          const osc = ctx.createOscillator();
          const dest = ctx.createMediaStreamDestination();
          osc.connect(dest);
          osc.start();
          dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
        }
        if (constraints.video) {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const c2d = canvas.getContext('2d');
          c2d.fillStyle = '#0284c7';
          c2d.fillRect(0, 0, 320, 180);
          const vStream = canvas.captureStream(5);
          vStream.getVideoTracks().forEach((t) => stream.addTrack(t));
        }
        return stream;
      };
    }, backendUrl);

    await page.goto(webUrl, { waitUntil: 'networkidle' });

    // Step 1: Register user
    await page.getByRole('button', { name: 'Create Account' }).click();
    await page.locator('#auth-fullname').fill('Priya Nair');
    await page.locator('#auth-org').fill('Kaveri FinTech');
    await page.locator('#auth-email').fill('priya@kaveri.in');
    await page.locator('#auth-password').fill('KaveriPass!2026');
    await page.getByRole('button', { name: 'Create Workspace' }).click();
    await page.getByText('Kaveri FinTech').waitFor({ timeout: 10000 });

    // Step 2: Sign out and sign back in
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await page.locator('#auth-email').fill('priya@kaveri.in');
    await page.locator('#auth-password').fill('KaveriPass!2026');
    await page.getByRole('button', { name: 'Sign In to Command Centre' }).click();
    await page.getByText('Start a New Meeting').waitFor({ timeout: 10000 });

    // Step 3: Create a meeting
    await page.getByLabel('Meeting Title').fill('RBI UPI Launch Sync');
    await page.getByLabel('Meeting Agenda').fill('Finalize launch date and security actions');
    await page.getByRole('button', { name: 'Create Meeting' }).click();
    await page.getByRole('heading', { name: 'RBI UPI Launch Sync' }).waitFor({ timeout: 10000 });

    // Step 4 & 5: Consent Prompt -> Start Face-to-Face Video Call -> Invite Guest -> Two-User Video Grid
    await page.getByRole('button', { name: 'Start Video Call' }).click();
    await page.getByRole('dialog', { name: 'Recording Consent Prompt' }).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Confirm Consent & Start' }).click();
    await page.getByText('LIVE VIDEO CALL').waitFor({ timeout: 10000 });
    await page.getByTestId('video-tile-local').waitFor({ timeout: 10000 });

    // Generate video invite link and join in a second unauthenticated browser context as Guest "Rohan"
    await page.getByRole('button', { name: 'Invite to Video Call' }).click();
    const inviteAnchor = page.locator('a[href*="?join="]');
    await inviteAnchor.waitFor({ timeout: 10000 });
    const inviteHref = await inviteAnchor.getAttribute('href');

    const videoGuestContext = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const videoGuestPage = await videoGuestContext.newPage();
    await videoGuestPage.addInitScript((apiBase) => {
      window.__VINXA_API_URL__ = apiBase;
      if (!navigator.mediaDevices) navigator.mediaDevices = {};
      navigator.mediaDevices.getUserMedia = async (constraints = { audio: true }) => {
        const stream = new MediaStream();
        if (constraints.audio) {
          const ctx = new AudioContext();
          const osc = ctx.createOscillator();
          const dest = ctx.createMediaStreamDestination();
          osc.connect(dest);
          osc.start();
          dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
        }
        if (constraints.video) {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const vStream = canvas.captureStream(5);
          vStream.getVideoTracks().forEach((t) => stream.addTrack(t));
        }
        return stream;
      };
    }, backendUrl);

    await videoGuestPage.goto(new URL(inviteHref, webUrl).toString(), { waitUntil: 'networkidle' });
    await videoGuestPage.locator('#guest-display-name').fill('Rohan');
    await videoGuestPage.getByRole('button', { name: 'Join Video Call' }).click();
    await videoGuestPage.getByLabel('Live Video Call Stage').waitFor({ timeout: 10000 });
    await page.getByText('Rohan', { exact: false }).first().waitFor({ timeout: 10000 });
    // Verify remote WebRTC video tile actually receives live video track
    await page.waitForFunction(() => {
      const tiles = Array.from(document.querySelectorAll('[data-testid^="video-tile-"]'));
      const remoteTile = tiles.find((el) => el.getAttribute('data-testid') !== 'video-tile-local');
      if (!remoteTile) return false;
      const v = remoteTile.querySelector('video');
      return Boolean(v && v.srcObject && v.srcObject.getVideoTracks().length > 0);
    }, { timeout: 10000 });
    await videoGuestContext.close();

    // Step 6: Stream live transcript updates over WebSocket, highlight moment, & upload real 2-speaker WAV fixture
    await page.getByLabel('Speaker Label').fill('Priya Nair');
    await page.getByLabel('Live Transcript Input').fill('We finalized the UPI launch for 20/01/2027 after RBI signoff.');
    await page.getByRole('button', { name: 'Send Segment' }).click();
    await page.getByText('We finalized the UPI launch for 20/01/2027 after RBI signoff.').waitFor({ timeout: 10000 });

    await page.getByRole('button', { name: 'Highlight Moment' }).click();
    await page.getByText(/HIGHLIGHTED MOMENTS \(1\)/).waitFor({ timeout: 10000 });

    await page.getByLabel('Speaker Label').fill('Rohan');
    await page.getByLabel('Live Transcript Input').fill('Rohan will submit the compliance report kal sham tak.');
    await page.getByRole('button', { name: 'Send Segment' }).click();
    await page.getByText('Rohan will submit the compliance report kal sham tak.').waitFor({ timeout: 10000 });

    // Upload real 2-speaker WAV audio fixture
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(wavFixturePath);
    await page.getByText('Voice activity detected for Speaker 2').waitFor({ timeout: 10000 });

    // Step 7 & 8: Stop recording -> auto-generates summary, decisions, and action items
    const stopBtn = page.getByRole('button', { name: 'Stop Recording' });
    if (await stopBtn.isVisible().catch(() => false)) {
      await stopBtn.click();
    }

    await page.getByRole('button', { name: 'Summary & Missed Brief' }).click();
    await page.getByText('Missed-Meeting Brief').waitFor({ timeout: 10000 });

    await page.getByRole('button', { name: /Decisions \(/ }).click();
    await page.getByText('We finalized the UPI launch for 20/01/2027').waitFor({ timeout: 10000 });

    await page.getByRole('button', { name: /Action Items \(/ }).click();
    await page.getByText('Rohan will submit the compliance report kal sham tak.').waitFor({ timeout: 10000 });

    // Generate Shareable Read-Only Link and open it in an unauthenticated page
    await page.getByRole('button', { name: 'Share Read-Only Link' }).click();
    const shareAnchor = page.locator('a[href*="?share="]');
    await shareAnchor.waitFor({ timeout: 10000 });
    const shareHref = await shareAnchor.getAttribute('href');
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.addInitScript((apiBase) => {
      window.__VINXA_API_URL__ = apiBase;
    }, backendUrl);
    await guestPage.goto(new URL(shareHref, webUrl).toString(), { waitUntil: 'networkidle' });
    await guestPage.getByText('READ-ONLY SHARED NOTES').waitFor({ timeout: 10000 });
    await guestPage.getByRole('heading', { name: 'RBI UPI Launch Sync' }).waitFor({ timeout: 10000 });
    await guestContext.close();

    // Browser refresh persistence check
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('RBI UPI Launch Sync').first().waitFor({ timeout: 10000 });

    // Step 11: Search the meeting
    await page.getByLabel('Search Meetings and Transcripts').fill('compliance report');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByText(/Search Results \(/).waitFor({ timeout: 10000 });

    // Step 12: Ask EVIA a question
    await page.getByRole('button', { name: 'EVIA Copilot', exact: true }).click();
    await page.getByLabel('Ask EVIA').fill('Who will submit the compliance report?');
    await page.getByRole('button', { name: 'Ask EVIA' }).click();
    await page.getByText('SOURCE EVIDENCE').waitFor({ timeout: 10000 });

    // Step 13 & 14: Export MD + PDF and delete the meeting
    await page.getByRole('button', { name: 'Live Meeting Room' }).click();
    await page.getByRole('button', { name: 'Export MD' }).click();
    await page.getByText('# RBI UPI Launch Sync').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Export PDF' }).click();
    await page.getByRole('button', { name: /Download .*\.pdf/ }).waitFor({ timeout: 10000 });

    await page.getByRole('button', { name: 'Delete Meeting' }).click();
    await page.getByText('No meetings yet.').waitFor({ timeout: 10000 });

    assert.ok(true);
    console.log('E2E_SUCCESS: All 14 Playwright end-to-end user workflow steps passed!');
  } finally {
    await browser.close();
    previewServer.httpServer.close();
    await backend.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
