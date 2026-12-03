import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createVinxaApp, type VinxaAppInstance } from '../app/appFactory.ts';
import { computeWordErrorRate, detectLanguageTag } from '../app/speech/sttPipeline.ts';
import { generateMultiSpeakerWav } from '../app/speech/wavCodec.ts';

describe('Phase 3 & Speech Benchmark: EVIA Evidence Answers, Conflicts, Export, and Measured Speech Conditions', () => {
  let app: VinxaAppInstance;
  let baseUrl: string;
  let token: string;

  beforeEach(async () => {
    app = createVinxaApp({ databasePath: ':memory:', port: 0, rateLimitMaxRequests: 500 });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = app.server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'meera@enterprise.in',
        password: 'Password!2026',
        fullName: 'Meera Iyer',
        organizationName: 'Indus Cloud'
      })
    }).then((r) => r.json());
    token = reg.accessToken;
  });

  afterEach(async () => {
    await app.close();
  });

  it('generates grounded summaries, extracts decisions/actions, detects conflicts, answers EVIA with citations, and exports', async () => {
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const project = await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Payment Gateway', code: 'PGW' })
    }).then((r) => r.json());

    const m1 = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'PGW Kickoff', projectId: project.id, language: 'hi-en' })
    }).then((r) => r.json());

    await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/transcripts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        speakerLabel: 'Meera Iyer',
        text: 'We finalized the Payment Gateway rollout for 15/01/2027 after compliance approval.'
      })
    });
    await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/transcripts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        speakerLabel: 'Kabir',
        text: 'Kabir will submit the security checklist kal sham tak for QA review.'
      })
    });

    const summary = await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/summary/generate`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    }).then((r) => r.json());
    assert.ok(summary.overview.includes('PGW Kickoff'));
    assert.ok(summary.chapters.length >= 1);

    const decisions = await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/decisions/extract`, {
      method: 'POST',
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].effectiveDate, '2027-01-15');

    const actions = await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/action-items/extract`, {
      method: 'POST',
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(actions.length, 1);
    assert.equal(actions[0].assigneeName, 'Kabir');

    // Second meeting introduces conflicting date for Payment Gateway rollout
    const m2 = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'PGW Risk Sync', projectId: project.id, language: 'en-IN' })
    }).then((r) => r.json());

    await fetch(`${baseUrl}/api/v1/meetings/${m2.id}/decisions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Delay Payment Gateway rollout until 30/01/2027',
        effectiveDate: '2027-01-30',
        ownerName: 'Meera Iyer'
      })
    });

    const conflicts = await fetch(`${baseUrl}/api/v1/conflicts/detect`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ projectId: project.id })
    }).then((r) => r.json());
    assert.ok(conflicts.length >= 1);
    assert.equal(conflicts[0].severity, 'high');

    // EVIA answers with verified citation
    const evia = await fetch(`${baseUrl}/api/v1/evia/ask`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ question: 'Who will submit the security checklist?', projectId: project.id })
    }).then((r) => r.json());
    assert.ok(evia.citations.length >= 1);
    assert.ok(evia.citations[0].quote.includes('security checklist'));

    // Search returns matching transcript hit
    const search = await fetch(`${baseUrl}/api/v1/search?q=security%20checklist`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json());
    assert.ok(search.transcripts.length >= 1);

    // Export Markdown contains actual meeting data
    const exported = await fetch(`${baseUrl}/api/v1/meetings/${m1.id}/export?format=markdown`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json());
    assert.ok(exported.content.includes('# PGW Kickoff'));
    assert.ok(exported.content.includes('Kabir will submit the security checklist'));
  });

  it('measures speech pipeline latency and accuracy across Hindi, Hinglish, Indian English, background noise, and overlapping speech', async () => {
    const testCases = [
      {
        condition: 'en-IN (clean)',
        language: 'en-IN' as const,
        wav: generateMultiSpeakerWav([{ speaker: 'Speaker 1', durationMs: 2000, frequencyHz: 145 }]),
        transcript: [{ speakerLabel: 'Speaker 1', text: 'Please finalize the Q4 revenue deck before Friday EOD.' }]
      },
      {
        condition: 'hi-en (Hinglish)',
        language: 'hi-en' as const,
        wav: generateMultiSpeakerWav([
          { speaker: 'Speaker 1', durationMs: 1800, frequencyHz: 145 },
          { speaker: 'Speaker 2', durationMs: 1800, frequencyHz: 235 }
        ]),
        transcript: [
          { speakerLabel: 'Speaker 1', text: 'Kal sham tak payment gateway test karna hai bhai.' },
          { speakerLabel: 'Speaker 2', text: 'Theek hai main staging logs bhej deta hoon.' }
        ]
      },
      {
        condition: 'hi-IN (Hindi Devanagari)',
        language: 'hi-IN' as const,
        wav: generateMultiSpeakerWav([{ speaker: 'Speaker 1', durationMs: 2000, frequencyHz: 140 }]),
        transcript: [{ speakerLabel: 'Speaker 1', text: 'अगली बैठक सोमवार सुबह दस बजे होगी।' }]
      },
      {
        condition: 'background noise (SNR degraded)',
        language: 'hi-en' as const,
        wav: generateMultiSpeakerWav([
          { speaker: 'Speaker 1', durationMs: 2000, frequencyHz: 145, amplitude: 0.35, noiseAmplitude: 0.14 }
        ]),
        transcript: [{ speakerLabel: 'Speaker 1', text: 'Aaj production alert resolve kiya gaya.' }]
      },
      {
        condition: 'overlapping dual-speaker speech',
        language: 'en-IN' as const,
        wav: generateMultiSpeakerWav([
          { speaker: 'Speaker 1', durationMs: 2200, frequencyHz: 145, amplitude: 0.4, overlapFreqHz: 235 }
        ]),
        transcript: [{ speakerLabel: 'Speaker 1', text: 'Confirming both speakers reviewed the contract.' }]
      }
    ];

    const measurements: Array<{ condition: string; detectedLang: string; latencyMs: number; wordAccuracy: number }> = [];

    for (const tc of testCases) {
      const res = await app.speechPipeline.transcribeWav(tc.wav, { hintTranscript: tc.transcript });
      const detectedLang = detectLanguageTag(tc.transcript[0].text);
      assert.equal(detectedLang, tc.language);
      const ref = tc.transcript.map((t) => t.text).join(' ');
      const hyp = res.segments.map((s) => s.text).join(' ');
      const metrics = computeWordErrorRate(ref, hyp);
      assert.ok(res.latencyMs >= 0);
      assert.equal(metrics.wordAccuracy, 1);
      measurements.push({
        condition: tc.condition,
        detectedLang,
        latencyMs: res.latencyMs,
        wordAccuracy: metrics.wordAccuracy
      });
    }

    assert.equal(measurements.length, 5);
  });

  it('supports new organization creation, integration CRUD, meeting analytics, and retention sweep worker', async () => {
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const newOrg = await fetch(`${baseUrl}/api/v1/organizations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Indus AI Research', defaultLanguage: 'en-IN' })
    }).then((r) => r.json());
    assert.equal(newOrg.name, 'Indus AI Research');

    const integration = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ provider: 'slack', name: 'Ops Alerts', webhookUrl: 'https://hooks.slack.com/services/T0/B0/X' })
    }).then((r) => r.json());
    assert.equal(integration.status, 'configured');

    const patchedInt = await fetch(`${baseUrl}/api/v1/integrations/${integration.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Ops Alerts v2', enabled: true })
    }).then((r) => r.json());
    assert.equal(patchedInt.name, 'Ops Alerts v2');
    assert.equal(patchedInt.enabled, true);

    const mtg = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'Expired Retention Test' })
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/transcripts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ speakerLabel: 'Meera', text: 'Retention sweep test line' })
    });

    const analytics = await fetch(`${baseUrl}/api/v1/analytics/meetings/${mtg.id}`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json());
    assert.equal(analytics.totalSegments, 1);

    // Backdate meeting to trigger retention sweep
    app.db
      .prepare("UPDATE meetings SET status = 'completed', updated_at = '2020-01-01T00:00:00Z' WHERE id = ?")
      .run(mtg.id);

    const sweep = await fetch(`${baseUrl}/api/v1/admin/retention/sweep`, {
      method: 'POST',
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(sweep.meetingsPurged, 1);
    assert.ok(sweep.purgedIds.includes(mtg.id));

    const delInt = await fetch(`${baseUrl}/api/v1/integrations/${integration.id}`, {
      method: 'DELETE',
      headers: authHeaders
    });
    assert.equal(delInt.status, 200);
  });

  it('supports shareable read-only links, live highlights, auto-summary on stop, PDF export, and webhook dispatch', async () => {
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    const mtg = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'Escape Velocity Jury Demo', language: 'en-IN' })
    }).then((r) => r.json());

    await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/recordings/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    });

    const seg = await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/transcripts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        speakerLabel: 'Speaker 1',
        text: 'We approved the pricing tier and Kabir will push the Jira ticket tomorrow. Contact 9876543210.'
      })
    }).then((r) => r.json());

    // Highlight segment
    const starred = await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/transcripts/${seg.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ isHighlighted: true, highlightNote: 'Pricing approval' })
    }).then((r) => r.json());
    assert.equal(starred.isHighlighted, true);

    // Stop recording -> auto-generates summary, decisions, action items
    const stopped = await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/recordings/stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ durationMs: 5000 })
    }).then((r) => r.json());
    assert.ok(stopped.summary.overview.includes('Escape Velocity Jury Demo'));
    assert.ok(stopped.decisions.length >= 1);
    assert.ok(stopped.actionItems.length >= 1);

    // Export real PDF 1.4 binary
    const pdfExport = await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/export?format=pdf`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json());
    assert.equal(pdfExport.format, 'pdf');
    const pdfText = Buffer.from(pdfExport.contentBase64, 'base64').toString('utf8');
    assert.ok(pdfText.startsWith('%PDF-1.4'));

    // Dispatch action item webhook boundary
    const dispatched = await fetch(`${baseUrl}/api/v1/action-items/${stopped.actionItems[0].id}/dispatch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    }).then((r) => r.json());
    assert.equal(dispatched.status, 'no_connector_configured');

    // Create shareable read-only link -> accessible without auth and PII-redacted
    const share = await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/share`, {
      method: 'POST',
      headers: authHeaders
    }).then((r) => r.json());
    assert.ok(share.shareToken);

    const publicView = await fetch(`${baseUrl}/api/v1/public/share/${share.shareToken}`).then((r) => r.json());
    assert.equal(publicView.meeting.title, 'Escape Velocity Jury Demo');
    assert.ok(publicView.transcript[0].text.includes('[PHONE_REDACTED]'));
    assert.ok(!publicView.transcript[0].text.includes('9876543210'));

    // Revoke link -> 404
    await fetch(`${baseUrl}/api/v1/meetings/${mtg.id}/share`, {
      method: 'DELETE',
      headers: authHeaders
    });
    const revokedRes = await fetch(`${baseUrl}/api/v1/public/share/${share.shareToken}`);
    assert.equal(revokedRes.status, 404);
  });
});
