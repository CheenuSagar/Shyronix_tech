export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatLanguageLabel(tag: string): string {
  switch (tag) {
    case 'en-IN':
      return 'Indian English';
    case 'hi-IN':
      return 'Hindi';
    case 'hi-en':
      return 'Hinglish';
    default:
      return 'Auto-Detect';
  }
}

export const SPEAKER_COLORS = [
  '#0369a1',
  '#6d28d9',
  '#047857',
  '#b45309',
  '#be185d',
  '#dc2626'
] as const;

export function getSpeakerColor(label: string): string {
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length];
}
