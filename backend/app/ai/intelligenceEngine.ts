import type {
  EviaCitation,
  MeetingChapter,
  TranscriptSegment
} from '../../../packages/shared-types/src/index.ts';
import type { AppConfig } from '../core/config.ts';
import { generateId } from '../security/crypto.ts';
import { parseIndianDeadline } from '../speech/indianDates.ts';

export interface GeneratedSummaryPayload {
  overview: string;
  keyPoints: string[];
  missedMeetingBrief: string;
  chapters: MeetingChapter[];
  provider: string;
  model: string;
}

export interface ExtractedDecisionDraft {
  title: string;
  rationale: string;
  ownerName: string;
  effectiveDate: string | null;
  evidenceSegmentId: string;
  evidenceQuote: string;
}

export interface ExtractedActionDraft {
  title: string;
  assigneeName: string;
  dueDateIso: string | null;
  dueDateSourceText: string | null;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  evidenceSegmentId: string;
  evidenceQuote: string;
}

const DECISION_CUE_REGEX = /\b(decided|approved|finalized|finalize|agreed|confirmed|lock|locked|final hai|tay hua|manzoor|resolve kiya)\b/i;
const ACTION_CUE_REGEX = /\b(will|action item|todo|need to|should|must|please|assign|prepare|send|review|deploy|fix|update|submit|bhej|bhejo|karna hai|karenge|banayenge|share karo|follow up)\b/i;
const URGENT_CUE_REGEX = /\b(urgent|asap|immediately|aaj|today|blocker|critical|jaldi)\b/i;
const HIGH_CUE_REGEX = /\b(kal|tomorrow|priority|important|deadline|client|release)\b/i;

function formatMsShort(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export class IntelligenceEngine {
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  async generateSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    useRedacted = false
  ): Promise<GeneratedSummaryPayload> {
    const finals = segments.filter((s) => !s.isPartial);
    if (finals.length === 0) {
      return {
        overview: `No transcript segments were recorded for "${meetingTitle}" yet.`,
        keyPoints: [],
        missedMeetingBrief: `Meeting "${meetingTitle}" currently has no spoken content to summarize.`,
        chapters: [],
        provider: 'local',
        model: 'vinxa-extractive-v1'
      };
    }

    // Provider boundary for Gemini / OpenAI when configured
    if (this.config.aiProvider === 'openai' && this.config.openaiApiKey) {
      try {
        return await this.callOpenAiSummary(meetingTitle, finals, useRedacted);
      } catch {
        // Fallback to local grounded summary
      }
    } else if (this.config.aiProvider === 'gemini' && this.config.geminiApiKey) {
      try {
        return await this.callGeminiSummary(meetingTitle, finals, useRedacted);
      } catch {
        // Fallback to local grounded summary
      }
    }

    const speakers = Array.from(new Set(finals.map((s) => s.speakerLabel)));
    const languages = Array.from(new Set(finals.map((s) => s.language)));
    const lines = finals.map((s) => (useRedacted ? s.redactedText : s.text));

    // Score sentences/segments by information density + cue words
    const scored = finals
      .map((seg, idx) => {
        const text = useRedacted ? seg.redactedText : seg.text;
        let score = Math.min(30, text.split(/\s+/).length);
        if (DECISION_CUE_REGEX.test(text)) score += 25;
        if (ACTION_CUE_REGEX.test(text)) score += 15;
        if (idx === 0 || idx === finals.length - 1) score += 8;
        return { seg, text, score };
      })
      .sort((a, b) => b.score - a.score);

    const keyPoints = scored
      .slice(0, Math.min(5, scored.length))
      .map((item) => `[${item.seg.speakerLabel} · ${formatMsShort(item.seg.startMs)}] ${item.text}`);

    const decisionsCount = finals.filter((s) => DECISION_CUE_REGEX.test(s.text)).length;
    const actionsCount = finals.filter((s) => ACTION_CUE_REGEX.test(s.text)).length;
    const totalDurationMs = Math.max(...finals.map((s) => s.endMs), 0);

    const overview = `${meetingTitle} involved ${speakers.length} speaker(s) (${speakers.join(', ')}) across ${finals.length} transcript segment(s) (${formatMsShort(totalDurationMs)}, languages: ${languages.join(', ')}). Key discussion covered: ${lines.slice(0, 2).join(' ')}`;

    const missedMeetingBrief = [
      `Catch-up for "${meetingTitle}":`,
      `• Participants active: ${speakers.join(', ')}.`,
      `• ${decisionsCount} decision cue(s) and ${actionsCount} action item cue(s) surfaced.`,
      keyPoints[0] ? `• Top takeaway: ${keyPoints[0]}` : '',
      keyPoints[1] ? `• Follow-up context: ${keyPoints[1]}` : ''
    ]
      .filter(Boolean)
      .join('\n');

    // Group into up to 3 chronological chapters
    const chunkSize = Math.max(1, Math.ceil(finals.length / Math.min(3, finals.length)));
    const chapters: MeetingChapter[] = [];
    for (let i = 0; i < finals.length; i += chunkSize) {
      const slice = finals.slice(i, i + chunkSize);
      const first = slice[0];
      const last = slice[slice.length - 1];
      const chapterTexts = slice.map((s) => (useRedacted ? s.redactedText : s.text));
      const highlights = chapterTexts
        .filter((t) => DECISION_CUE_REGEX.test(t) || ACTION_CUE_REGEX.test(t))
        .slice(0, 2);
      chapters.push({
        id: generateId('chp'),
        title: `Part ${chapters.length + 1}: ${first.speakerLabel} discussion`,
        startMs: first.startMs,
        endMs: last.endMs,
        summary: chapterTexts.slice(0, 2).join(' '),
        highlights: highlights.length > 0 ? highlights : [chapterTexts[0]]
      });
    }

    return {
      overview,
      keyPoints,
      missedMeetingBrief,
      chapters,
      provider: 'local',
      model: 'vinxa-extractive-v1'
    };
  }

  extractDecisions(segments: TranscriptSegment[], useRedacted = false, referenceDate = new Date()): ExtractedDecisionDraft[] {
    const results: ExtractedDecisionDraft[] = [];
    for (const seg of segments) {
      if (seg.isPartial) continue;
      const text = useRedacted ? seg.redactedText : seg.text;
      if (!DECISION_CUE_REGEX.test(text)) continue;
      const parsedDate = parseIndianDeadline(text, referenceDate);
      results.push({
        title: text.length > 110 ? `${text.slice(0, 107)}...` : text,
        rationale: `Extracted from ${seg.speakerLabel} at ${formatMsShort(seg.startMs)}`,
        ownerName: seg.speakerLabel,
        effectiveDate: parsedDate.dueDateIso,
        evidenceSegmentId: seg.id,
        evidenceQuote: text
      });
    }
    return results;
  }

  extractActionItems(segments: TranscriptSegment[], useRedacted = false, referenceDate = new Date()): ExtractedActionDraft[] {
    const results: ExtractedActionDraft[] = [];
    for (const seg of segments) {
      if (seg.isPartial) continue;
      const text = useRedacted ? seg.redactedText : seg.text;
      if (!ACTION_CUE_REGEX.test(text)) continue;

      const parsedDate = parseIndianDeadline(text, referenceDate);
      const priority: ExtractedActionDraft['priority'] = URGENT_CUE_REGEX.test(text)
        ? 'urgent'
        : HIGH_CUE_REGEX.test(text)
          ? 'high'
          : 'medium';

      // Simple named assignee extraction (e.g. "Rohan will...", "Priya kal...")
      const assigneeMatch = text.match(/^([A-Z][a-z]{2,20})\s+(?:will|should|must|kal|aaj|ko|needs to)/);
      const assigneeName = assigneeMatch ? assigneeMatch[1] : seg.speakerLabel;

      results.push({
        title: text.length > 120 ? `${text.slice(0, 117)}...` : text,
        assigneeName,
        dueDateIso: parsedDate.dueDateIso,
        dueDateSourceText: parsedDate.dueDateSourceText,
        priority,
        evidenceSegmentId: seg.id,
        evidenceQuote: text
      });
    }
    return results;
  }

  answerEviaQuestion(
    question: string,
    corpus: Array<{
      meetingId: string;
      meetingTitle: string;
      segmentId: string;
      speakerLabel: string;
      startMs: number;
      text: string;
    }>
  ): { answer: string; confidence: number; citations: EviaCitation[] } {
    const qTokens = new Set(tokenize(question));
    if (qTokens.size === 0 || corpus.length === 0) {
      return {
        answer: 'No meeting evidence is available yet to answer this question. Record or add transcript content first.',
        confidence: 0,
        citations: []
      };
    }

    const ranked = corpus
      .map((item) => {
        const docTokens = tokenize(item.text);
        let hits = 0;
        for (const t of qTokens) {
          if (docTokens.includes(t)) hits += 1;
        }
        // Boost exact substring phrase overlap
        const lowerText = item.text.toLowerCase();
        const lowerQ = question.toLowerCase();
        const phraseBonus = lowerText.includes(lowerQ) ? 2 : 0;
        const score = hits / qTokens.size + phraseBonus;
        return { item, score, hits };
      })
      .filter((r) => r.hits > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    if (ranked.length === 0) {
      return {
        answer: `I searched ${corpus.length} transcript segment(s) but found no direct evidence matching "${question}".`,
        confidence: 0.1,
        citations: []
      };
    }

    const citations: EviaCitation[] = ranked.map((r) => ({
      meetingId: r.item.meetingId,
      meetingTitle: r.item.meetingTitle,
      segmentId: r.item.segmentId,
      speakerLabel: r.item.speakerLabel,
      startMs: r.item.startMs,
      quote: r.item.text,
      relevanceScore: Math.min(0.99, Math.round(r.score * 100) / 100)
    }));

    const topBullets = citations
      .slice(0, 3)
      .map((c) => `• ${c.speakerLabel} (${c.meetingTitle} @ ${formatMsShort(c.startMs)}): "${c.quote}"`)
      .join('\n');

    const confidence = Math.min(0.96, Math.max(0.45, Math.round((ranked[0].score / 1.1) * 100) / 100));
    return {
      answer: `Based on ${citations.length} verified transcript evidence snippet(s):\n${topBullets}`,
      confidence,
      citations
    };
  }

  async answerEviaQuestionWithAi(
    question: string,
    corpus: Array<{
      meetingId: string;
      meetingTitle: string;
      segmentId: string;
      speakerLabel: string;
      startMs: number;
      text: string;
    }>
  ): Promise<{ answer: string; confidence: number; citations: EviaCitation[]; provider: string }> {
    const localResult = this.answerEviaQuestion(question, corpus);
    if (corpus.length === 0) {
      return { ...localResult, provider: 'local-evia-rag' };
    }

    const contextSnippets =
      localResult.citations.length > 0
        ? localResult.citations.map((c) => `- [${c.meetingTitle} | ${c.speakerLabel} @ ${formatMsShort(c.startMs)}] ${c.quote}`)
        : corpus.slice(0, 8).map((c) => `- [${c.meetingTitle} | ${c.speakerLabel} @ ${formatMsShort(c.startMs)}] ${c.text}`);

    const prompt = [
      'You are EVIA, VINXA LIVE AI Meeting Copilot. Answer factually using ONLY the verified transcript evidence below. Reply concisely in clear English or Hinglish matching the question language, and mention speaker/timestamp where helpful.',
      `Question: ${question}`,
      'Transcript Evidence:',
      ...contextSnippets
    ].join('\n');

    if (this.config.aiProvider === 'gemini' && this.config.geminiApiKey) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(this.config.geminiApiKey)}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });
        if (resp.ok) {
          const json = (await resp.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) {
            return {
              answer: text,
              confidence: Math.max(localResult.confidence, 0.78),
              citations: localResult.citations,
              provider: 'gemini-evia-rag'
            };
          }
        }
      } catch {
        // Fallback to local RAG
      }
    } else if (this.config.aiProvider === 'openai' && this.config.openaiApiKey) {
      try {
        const resp = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.openaiApiKey}`
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }]
          })
        });
        if (resp.ok) {
          const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = json.choices?.[0]?.message?.content?.trim();
          if (text) {
            return {
              answer: text,
              confidence: Math.max(localResult.confidence, 0.78),
              citations: localResult.citations,
              provider: 'openai-evia-rag'
            };
          }
        }
      } catch {
        // Fallback to local RAG
      }
    }

    return { ...localResult, provider: 'local-evia-rag' };
  }

  detectDecisionConflicts(
    decisions: Array<{
      id: string;
      meetingId: string;
      projectId: string | null;
      title: string;
      effectiveDate: string | null;
      createdAt: string;
    }>
  ): Array<{
    projectId: string | null;
    topic: string;
    description: string;
    severity: 'low' | 'medium' | 'high';
    sourceMeetingId: string;
    conflictingMeetingId: string;
    sourceEvidence: string;
    conflictingEvidence: string;
  }> {
    const conflicts: Array<{
      projectId: string | null;
      topic: string;
      description: string;
      severity: 'low' | 'medium' | 'high';
      sourceMeetingId: string;
      conflictingMeetingId: string;
      sourceEvidence: string;
      conflictingEvidence: string;
    }> = [];

    const stopWords = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'hai', 'karna', 'we', 'will', 'decided', 'approved', 'finalized']);

    for (let i = 0; i < decisions.length; i += 1) {
      for (let j = i + 1; j < decisions.length; j += 1) {
        const a = decisions[i];
        const b = decisions[j];
        if (a.meetingId === b.meetingId) continue;

        const tokensA = new Set(tokenize(a.title).filter((w) => !stopWords.has(w)));
        const tokensB = new Set(tokenize(b.title).filter((w) => !stopWords.has(w)));
        const shared = Array.from(tokensA).filter((t) => tokensB.has(t));
        if (shared.length < 2) continue;

        const dateMismatch = Boolean(a.effectiveDate && b.effectiveDate && a.effectiveDate !== b.effectiveDate);
        const polarityA = /\b(cancel|delay|postpone|pause|reject|rollback|stop|nahi)\b/i.test(a.title);
        const polarityB = /\b(cancel|delay|postpone|pause|reject|rollback|stop|nahi)\b/i.test(b.title);
        const polarityClash = polarityA !== polarityB;

        if (dateMismatch || polarityClash) {
          conflicts.push({
            projectId: b.projectId ?? a.projectId,
            topic: shared.slice(0, 3).join(' '),
            description: dateMismatch
              ? `Conflicting target dates (${a.effectiveDate} vs ${b.effectiveDate}) on topic "${shared.slice(0, 3).join(' ')}"`
              : `Conflicting decision direction detected across meetings on "${shared.slice(0, 3).join(' ')}"`,
            severity: polarityClash ? 'high' : 'medium',
            sourceMeetingId: a.meetingId,
            conflictingMeetingId: b.meetingId,
            sourceEvidence: a.title,
            conflictingEvidence: b.title
          });
        }
      }
    }

    return conflicts;
  }

  private async callOpenAiSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    useRedacted: boolean
  ): Promise<GeneratedSummaryPayload> {
    const transcriptText = segments
      .map((s) => `${s.speakerLabel} (${formatMsShort(s.startMs)}): ${useRedacted ? s.redactedText : s.text}`)
      .join('\n');

    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.openaiApiKey}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'Summarize the meeting transcript factually as JSON with keys: overview (string), keyPoints (string[]), missedMeetingBrief (string).'
          },
          { role: 'user', content: `Meeting: ${meetingTitle}\n\n${transcriptText}` }
        ]
      })
    });

    if (!resp.ok) {
      throw new Error(`OpenAI summary error ${resp.status}`);
    }
    const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = JSON.parse(json.choices?.[0]?.message?.content ?? '{}') as {
      overview?: string;
      keyPoints?: string[];
      missedMeetingBrief?: string;
    };

    return {
      overview: parsed.overview ?? `Summary for ${meetingTitle}`,
      keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
      missedMeetingBrief: parsed.missedMeetingBrief ?? '',
      chapters: [],
      provider: 'openai',
      model: 'gpt-4o-mini'
    };
  }

  private async callGeminiSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    useRedacted: boolean
  ): Promise<GeneratedSummaryPayload> {
    const transcriptText = segments
      .map((s) => `${s.speakerLabel} (${formatMsShort(s.startMs)}): ${useRedacted ? s.redactedText : s.text}`)
      .join('\n');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(this.config.geminiApiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Return valid JSON only with keys overview (string), keyPoints (string[]), missedMeetingBrief (string) for meeting "${meetingTitle}":\n${transcriptText}`
              }
            ]
          }
        ],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    if (!resp.ok) throw new Error(`Gemini summary error ${resp.status}`);
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const raw = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    const parsed = JSON.parse(raw) as { overview?: string; keyPoints?: string[]; missedMeetingBrief?: string };
    return {
      overview: parsed.overview ?? `Summary for ${meetingTitle}`,
      keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
      missedMeetingBrief: parsed.missedMeetingBrief ?? '',
      chapters: [],
      provider: 'gemini',
      model: 'gemini-2.0-flash'
    };
  }
}
