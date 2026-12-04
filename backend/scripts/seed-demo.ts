import fs from 'node:fs';
import path from 'node:path';
import { createVinxaApp } from '../app/appFactory.ts';
import { REPO_ROOT } from '../app/core/config.ts';
import { generateMultiSpeakerWav } from '../app/speech/wavCodec.ts';

async function seedDemo() {
  const app = createVinxaApp();

  // Generate backup 2-speaker WAV fixture for demo and offline testing
  const fixtureDir = path.join(REPO_ROOT, 'backend', 'tests', 'fixtures');
  fs.mkdirSync(fixtureDir, { recursive: true });
  const wavBuf = generateMultiSpeakerWav([
    { speaker: 'Speaker 1', durationMs: 2000, frequencyHz: 145, amplitude: 0.48 },
    { speaker: 'Speaker 2', durationMs: 2000, frequencyHz: 240, amplitude: 0.45 },
    { speaker: 'Speaker 1', durationMs: 1500, frequencyHz: 150, amplitude: 0.42, overlapFreqHz: 235 }
  ]);
  const wavPath = path.join(fixtureDir, 'demo-two-speaker.wav');
  fs.writeFileSync(wavPath, wavBuf);

  const demoEmail = 'aarav@vinxalive.demo';
  let session;
  try {
    session = app.authService.register({
      email: demoEmail,
      password: 'DemoUser!2026',
      fullName: 'Aarav Mehta',
      organizationName: 'BharatPay Engineering'
    });
  } catch {
    session = app.authService.login({ email: demoEmail, password: 'DemoUser!2026' });
  }

  const orgId = session.organization.id;
  const userId = session.user.id;

  const existingMeetings = app.meetingService.listMeetings(orgId);
  if (existingMeetings.length === 0) {
    const project = app.enterpriseService.createProject(orgId, userId, {
      name: 'UPI Autopay v3 Launch',
      code: 'UPI3',
      description: 'Core payment gateway upgrade and RBI compliance rollout'
    });

    const m1 = app.meetingService.createMeeting(orgId, userId, demoEmail, {
      title: 'UPI Autopay Sprint Planning',
      agenda: 'Finalize release date, RBI webhook retry policy, and Hinglish merchant alerts.',
      projectId: project.id,
      language: 'hi-en',
      participants: ['Aarav Mehta', 'Priya Nair', 'Rohan Kulkarni']
    });

    const segments1 = [
      {
        speakerLabel: 'Aarav Mehta',
        startMs: 0,
        endMs: 4200,
        text: 'Welcome team. Aaj humein UPI Autopay v3 launch timeline lock karni hai.'
      },
      {
        speakerLabel: 'Priya Nair',
        startMs: 4500,
        endMs: 9200,
        text: 'We finalized the production rollout date for 15 January 2027 after RBI sandbox signoff.'
      },
      {
        speakerLabel: 'Rohan Kulkarni',
        startMs: 9500,
        endMs: 14500,
        text: 'Rohan will prepare the load test report kal sham tak and share with QA. Contact test desk at 9876543210 if sandbox fails.'
      },
      {
        speakerLabel: 'Aarav Mehta',
        startMs: 14800,
        endMs: 19500,
        text: 'Agreed, we approved webhook exponential backoff up to 5 retries for merchant callbacks.'
      }
    ];

    for (const s of segments1) {
      app.meetingService.addTranscriptSegment(orgId, m1.id, { ...s, source: 'manual' });
    }
    app.meetingService.updateMeeting(orgId, m1.id, {
      status: 'completed',
      startedAt: new Date(Date.now() - 3600_000).toISOString(),
      endedAt: new Date(Date.now() - 3500_000).toISOString(),
      durationMs: 19500
    });
    await app.meetingService.generateSummary(orgId, m1.id);
    app.meetingService.extractAndStoreDecisions(orgId, m1.id);
    app.meetingService.extractAndStoreActionItems(orgId, m1.id);

    const m2 = app.meetingService.createMeeting(orgId, userId, demoEmail, {
      title: 'Architecture & Security Review',
      agenda: 'Check DPDP redaction and rollout schedule risks.',
      projectId: project.id,
      language: 'en-IN',
      participants: ['Aarav Mehta', 'Priya Nair']
    });
    app.meetingService.addTranscriptSegment(orgId, m2.id, {
      speakerLabel: 'Priya Nair',
      startMs: 0,
      endMs: 5000,
      text: 'Security audit requested we delay the production rollout date to 30 January 2027 until DPDP PII masking is verified.'
    });
    app.meetingService.updateMeeting(orgId, m2.id, { status: 'completed', durationMs: 5000 });
    await app.meetingService.generateSummary(orgId, m2.id);
    app.meetingService.createDecision(orgId, m2.id, {
      title: 'Delay production rollout date for UPI Autopay v3 to 30 January 2027',
      rationale: 'Wait for DPDP PII masking verification',
      ownerName: 'Priya Nair',
      status: 'proposed',
      effectiveDate: '2027-01-30'
    });

    app.enterpriseService.detectAndSaveConflicts(orgId, project.id);
    await app.enterpriseService.askEvia(orgId, userId, {
      question: 'What was decided about UPI Autopay rollout and retries?'
    });
    app.enterpriseService.registerDevice(orgId, userId, {
      name: 'Command Centre Studio Mic',
      platform: 'windows',
      appVersion: '1.0.0',
      micLabel: 'Realtek HD Audio Array'
    });
    app.enterpriseService.createIntegration(orgId, {
      provider: 'slack',
      name: 'Engineering Alerts (#upi-war-room)',
      enabled: false
    });
  }

  console.log(`Demo workspace seeded cleanly. Audio fixture saved to ${wavPath}`);
  await app.close();
}

void seedDemo();
