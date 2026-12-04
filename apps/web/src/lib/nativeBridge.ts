import type {
  ActionItem,
  Decision,
  LanguageTag,
  Meeting,
  MeetingSummary,
  TranscriptSegment
} from '../../../../packages/shared-types/src/index.ts';
import { triggerFileDownload } from './apiClient.ts';

interface PluginListenerHandle {
  remove: () => Promise<void>;
}

interface VinxaNativePluginInterface {
  isAvailable: () => Promise<{ available: boolean; speechAvailable: boolean }>;
  startSpeechCapture: (opts: { language: string }) => Promise<{ started: boolean; language: string }>;
  stopSpeechCapture: () => Promise<{ stopped: boolean }>;
  shareContent: (opts: {
    title: string;
    text?: string;
    url?: string;
    fileBase64?: string;
    fileName?: string;
    mimeType?: string;
  }) => Promise<{ shared: boolean }>;
  addListener: (
    eventName: 'speechPartial' | 'speechFinal' | 'speechRms' | 'speechStatus',
    cb: (data: Record<string, unknown>) => void
  ) => Promise<PluginListenerHandle>;
}

function getVinxaNativePlugin(): VinxaNativePluginInterface | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { VinxaNative?: VinxaNativePluginInterface } };
  }).Capacitor;
  const plugin = cap?.Plugins?.VinxaNative;
  return plugin ?? null;
}

export async function checkNativeSpeechAvailable(): Promise<boolean> {
  const plugin = getVinxaNativePlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.isAvailable();
    return Boolean(res?.available && res?.speechAvailable);
  } catch {
    return false;
  }
}

export function isNativeMobileRuntime(): boolean {
  return Boolean(getVinxaNativePlugin());
}

export async function startNativeSpeechCapture(
  language: LanguageTag,
  callbacks: {
    onPartial: (text: string) => void;
    onFinal: (text: string) => void;
    onRms: (level: number) => void;
    onStatus?: (message: string) => void;
  }
): Promise<() => Promise<void>> {
  const plugin = getVinxaNativePlugin();
  if (!plugin) {
    throw new Error('Native speech plugin unavailable');
  }

  const handles: PluginListenerHandle[] = [];
  handles.push(
    await plugin.addListener('speechPartial', (ev) => {
      if (typeof ev.text === 'string' && ev.text.trim()) {
        callbacks.onPartial(ev.text.trim());
      }
    })
  );
  handles.push(
    await plugin.addListener('speechFinal', (ev) => {
      if (typeof ev.text === 'string' && ev.text.trim()) {
        callbacks.onFinal(ev.text.trim());
      }
    })
  );
  handles.push(
    await plugin.addListener('speechRms', (ev) => {
      if (typeof ev.level === 'number') {
        callbacks.onRms(ev.level);
      }
    })
  );
  handles.push(
    await plugin.addListener('speechStatus', (ev) => {
      if (typeof ev.message === 'string' && callbacks.onStatus) {
        callbacks.onStatus(ev.message);
      }
    })
  );

  const locale = language === 'hi-IN' ? 'hi-IN' : 'en-IN';
  await plugin.startSpeechCapture({ language: locale });

  return async () => {
    for (const h of handles) {
      await h.remove().catch(() => {});
    }
    await plugin.stopSpeechCapture().catch(() => {});
  };
}

export async function stopNativeSpeechCapture(): Promise<void> {
  const plugin = getVinxaNativePlugin();
  if (!plugin) return;
  await plugin.stopSpeechCapture().catch(() => {});
}

export async function shareNotesNatively(opts: {
  title: string;
  text?: string;
  url?: string;
  fileBase64?: string;
  fileName?: string;
  mimeType?: string;
}): Promise<'native' | 'web_share' | 'fallback'> {
  const plugin = getVinxaNativePlugin();
  if (plugin) {
    await plugin.shareContent(opts);
    return 'native';
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    if (opts.fileBase64 && opts.fileName) {
      try {
        const binary = atob(opts.fileBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const file = new File([bytes], opts.fileName, { type: opts.mimeType ?? 'application/pdf' });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ title: opts.title, text: opts.text, files: [file] });
          return 'web_share';
        }
      } catch {
        // fall through to text share or download
      }
    } else {
      try {
        await navigator.share({
          title: opts.title,
          text: opts.text,
          ...(opts.url ? { url: opts.url } : {})
        });
        return 'web_share';
      } catch {
        // fall through
      }
    }
  }

  if (opts.fileBase64 && opts.fileName) {
    triggerFileDownload(opts.fileName, opts.fileBase64, opts.mimeType ?? 'application/pdf', true);
    return 'fallback';
  }

  const combined = [opts.text, opts.url].filter(Boolean).join('\n\n');
  if (combined && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(combined).catch(() => {});
  }
  return 'fallback';
}

export function buildShareableSummaryText(
  meeting: Meeting,
  summary: MeetingSummary | null,
  decisions: Decision[],
  actions: ActionItem[],
  shareUrl: string | null
): string {
  const lines: string[] = [`VINXA LIVE Notes — ${meeting.title}`];
  if (summary?.overview) {
    lines.push('', `Summary: ${summary.overview}`);
  }
  if (decisions.length > 0) {
    lines.push('', 'Decisions:');
    decisions.slice(0, 5).forEach((d, idx) => {
      lines.push(`${idx + 1}. ${d.title}`);
    });
  }
  if (actions.length > 0) {
    lines.push('', 'Action Items:');
    actions.slice(0, 6).forEach((a, idx) => {
      const due = a.dueDateIso ? ` (Due ${a.dueDateIso})` : a.dueDateSourceText ? ` (${a.dueDateSourceText})` : '';
      lines.push(`${idx + 1}. ${a.title} — ${a.assigneeName}${due}`);
    });
  }
  if (shareUrl) {
    lines.push('', `Full Notes: ${shareUrl}`);
  }
  return lines.join('\n');
}

export function generateOfflineFallbackIntelligence(
  meeting: Meeting,
  segments: TranscriptSegment[]
): {
  summary: MeetingSummary;
  decisions: Decision[];
  actionItems: ActionItem[];
} {
  const now = new Date().toISOString();
  const keyPoints = segments.slice(-6).map((s) => `${s.speakerLabel}: ${s.text}`);
  const overview =
    segments.length > 0
      ? `Captured ${segments.length} transcript line(s) for "${meeting.title}" (generated locally on device).`
      : `Meeting "${meeting.title}" recorded locally.`;

  const decisionRegex = /\b(decided|finalized|approved|agreed|confirmed|freeze|launch)\b/i;
  const actionRegex = /\b(will|need to|submit|send|share|prepare|follow up|kal|aaj|by tomorrow|action)\b/i;

  const decisions: Decision[] = segments
    .filter((s) => decisionRegex.test(s.text))
    .slice(0, 5)
    .map((s, idx) => ({
      id: `local_dec_${idx + 1}`,
      orgId: meeting.orgId,
      meetingId: meeting.id,
      projectId: meeting.projectId,
      title: s.text,
      rationale: `Captured by ${s.speakerLabel}`,
      ownerName: s.speakerLabel,
      status: 'approved',
      effectiveDate: null,
      evidenceSegmentId: s.id,
      evidenceQuote: s.text,
      createdAt: now,
      updatedAt: now
    }));

  const actionItems: ActionItem[] = segments
    .filter((s) => actionRegex.test(s.text))
    .slice(0, 6)
    .map((s, idx) => ({
      id: `local_act_${idx + 1}`,
      orgId: meeting.orgId,
      meetingId: meeting.id,
      projectId: meeting.projectId,
      title: s.text,
      assigneeName: s.speakerLabel,
      dueDateIso: null,
      dueDateSourceText: null,
      priority: 'medium',
      status: 'open',
      evidenceSegmentId: s.id,
      evidenceQuote: s.text,
      externalRef: null,
      createdAt: now,
      updatedAt: now
    }));

  const summary: MeetingSummary = {
    id: `local_sum_${meeting.id}`,
    orgId: meeting.orgId,
    meetingId: meeting.id,
    overview,
    keyPoints,
    missedMeetingBrief: [overview, ...keyPoints.map((k) => `- ${k}`)].join('\n'),
    chapters: [],
    provider: 'offline-local-ondevice',
    model: 'rule-extractor-v1',
    generatedAt: now
  };

  return { summary, decisions, actionItems };
}

function escapePdfTextClient(str: string): string {
  return str
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapPdfLineClient(text: string, maxChars = 86): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    if (!line) {
      line = w;
    } else if (line.length + 1 + w.length <= maxChars) {
      line += ` ${w}`;
    } else {
      out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

export function buildLocalMeetingPdfExport(
  meeting: Meeting,
  summary: MeetingSummary | null,
  decisions: Decision[],
  actions: ActionItem[],
  segments: TranscriptSegment[],
  showRedacted: boolean
): { filename: string; content: string; contentType: string; contentBase64: string } {
  const slug = meeting.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || meeting.id;
  const rawLines: string[] = [
    `Status: ${meeting.status} | Language: ${meeting.language} | Duration: ${Math.round(meeting.durationMs / 1000)}s`,
    '',
    'SUMMARY',
    summary?.overview ?? 'Meeting transcript captured.',
    '',
    'DECISIONS',
    ...(decisions.length ? decisions.map((d) => `- [${d.status}] ${d.title} (${d.ownerName})`) : ['- None']),
    '',
    'ACTION ITEMS',
    ...(actions.length
      ? actions.map((a) => `- [${a.status}] ${a.title} -> ${a.assigneeName}${a.dueDateIso ? ` (Due ${a.dueDateIso})` : ''}`)
      : ['- None']),
    '',
    'TRANSCRIPT',
    ...(segments.length
      ? segments.map((s) => {
          const sec = Math.floor(s.startMs / 1000);
          const mm = String(Math.floor(sec / 60)).padStart(2, '0');
          const ss = String(sec % 60).padStart(2, '0');
          return `[${mm}:${ss}] ${s.speakerLabel}: ${showRedacted ? s.redactedText : s.text}`;
        })
      : ['No transcript segments recorded.'])
  ];

  const title = `VINXA LIVE - ${meeting.title}`;
  const wrapped: string[] = [title, '='.repeat(Math.min(60, title.length)), ''];
  for (const ln of rawLines) {
    if (!ln.trim()) wrapped.push('');
    else wrapped.push(...wrapPdfLineClient(ln, 86));
  }

  const linesPerPage = 48;
  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) {
    pages.push(wrapped.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([title]);

  const objects: string[] = ['1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'];
  const pageObjIds: number[] = [];
  let nextId = 4;
  const contentObjects: Array<{ pageId: number; contentId: number; stream: string }> = [];

  for (const pageLines of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjIds.push(pageId);
    const ops = ['BT', '/F1 10 Tf', '50 760 Td', '14 TL'];
    pageLines.forEach((ln, idx) => {
      const esc = escapePdfTextClient(ln);
      ops.push(idx === 0 ? `(${esc}) Tj` : `T* (${esc}) Tj`);
    });
    ops.push('ET');
    contentObjects.push({ pageId, contentId, stream: ops.join('\n') });
  }

  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  for (const item of contentObjects) {
    objects.push(
      `${item.pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${item.contentId} 0 R >>\nendobj\n`
    );
    objects.push(`${item.contentId} 0 obj\n<< /Length ${item.stream.length} >>\nstream\n${item.stream}\nendstream\nendobj\n`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return {
    filename: `${slug}.pdf`,
    content: rawLines.join('\n'),
    contentType: 'application/pdf',
    contentBase64: btoa(pdf)
  };
}

interface VinxaScreenSharePluginInterface {
  startCapture: () => Promise<{ started: boolean }>;
  stopCapture: () => Promise<void>;
  addListener: (
    eventName: 'frame' | 'stopped',
    cb: (data: Record<string, unknown>) => void
  ) => Promise<PluginListenerHandle>;
}

function getVinxaScreenSharePlugin(): VinxaScreenSharePluginInterface | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { Plugins?: { VinxaScreenShare?: VinxaScreenSharePluginInterface } };
  }).Capacitor;
  return cap?.Plugins?.VinxaScreenShare ?? null;
}

export function isNativeScreenShareAvailable(): boolean {
  return Boolean(getVinxaScreenSharePlugin());
}

export async function startNativeScreenShare(onStopped?: () => void): Promise<{
  stream: MediaStream;
  stop: () => Promise<void>;
}> {
  const plugin = getVinxaScreenSharePlugin();
  if (!plugin) {
    throw new Error('Native screen share plugin is unavailable.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = 540;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const handles: PluginListenerHandle[] = [];
  let closed = false;
  let drawing = false;

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    for (const h of handles) {
      await h.remove().catch(() => {});
    }
    await plugin.stopCapture().catch(() => {});
  };

  handles.push(
    await plugin.addListener('frame', (ev) => {
      if (closed || drawing || typeof ev.dataUrl !== 'string') return;
      drawing = true;
      const img = new Image();
      img.onload = () => {
        if (!closed && ctx) {
          if (img.width > 0 && img.height > 0 && (canvas.width !== img.width || canvas.height !== img.height)) {
            canvas.width = img.width;
            canvas.height = img.height;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        }
        drawing = false;
      };
      img.onerror = () => {
        drawing = false;
      };
      img.src = ev.dataUrl;
    })
  );

  handles.push(
    await plugin.addListener('stopped', () => {
      void cleanup();
      onStopped?.();
    })
  );

  try {
    await plugin.startCapture();
  } catch (err) {
    await cleanup();
    throw err;
  }

  const streamCanvas = canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };
  if (typeof streamCanvas.captureStream !== 'function') {
    await cleanup();
    throw new Error('Canvas stream capture is unsupported in this WebView.');
  }
  const stream = streamCanvas.captureStream(8);
  return {
    stream,
    stop: async () => {
      stream.getTracks().forEach((t) => t.stop());
      await cleanup();
    }
  };
}

export async function stopNativeScreenShare(): Promise<void> {
  const plugin = getVinxaScreenSharePlugin();
  if (!plugin) return;
  await plugin.stopCapture().catch(() => {});
}
