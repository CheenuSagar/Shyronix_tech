const WEEKDAY_MAP: Record<string, number> = {
  ravivar: 0,
  sunday: 0,
  somvar: 1,
  somvaar: 1,
  monday: 1,
  mangalvar: 2,
  mangalvaar: 2,
  tuesday: 2,
  budhvar: 3,
  budhvaar: 3,
  wednesday: 3,
  guruvar: 4,
  brihaspativar: 4,
  thursday: 4,
  shukravar: 5,
  shukravaar: 5,
  friday: 5,
  shanivar: 6,
  shanivaar: 6,
  saturday: 6
};

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11
};

export interface ParsedIndianDeadline {
  dueDateIso: string | null;
  dueDateSourceText: string | null;
}

function toIstDateIso(date: Date): string {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const ist = new Date(date.getTime() + istOffsetMs);
  return ist.toISOString().slice(0, 10);
}

export function parseIndianDeadline(text: string, referenceDate = new Date()): ParsedIndianDeadline {
  const lower = text.toLowerCase();

  // 1. DD/MM/YYYY or DD-MM-YYYY (Indian standard DMY)
  const dmyMatch = lower.match(/\b(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|1[0-2])[/-](20\d{2})\b/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]) - 1;
    const year = Number(dmyMatch[3]);
    const d = new Date(Date.UTC(year, month, day));
    if (!Number.isNaN(d.getTime())) {
      return { dueDateIso: d.toISOString().slice(0, 10), dueDateSourceText: dmyMatch[0] };
    }
  }

  // 2. DD Month [YYYY]
  const monthRegex = new RegExp(
    `\\b(0?[1-9]|[12]\\d|3[01])\\s+(${Object.keys(MONTH_MAP).join('|')})(?:\\s+(20\\d{2}))?\\b`
  );
  const ddMonth = lower.match(monthRegex);
  if (ddMonth) {
    const day = Number(ddMonth[1]);
    const month = MONTH_MAP[ddMonth[2]];
    const year = ddMonth[3] ? Number(ddMonth[3]) : referenceDate.getUTCFullYear();
    const d = new Date(Date.UTC(year, month, day));
    if (!Number.isNaN(d.getTime())) {
      return { dueDateIso: d.toISOString().slice(0, 10), dueDateSourceText: ddMonth[0] };
    }
  }

  // 3. Parso / Day after tomorrow
  if (/\b(parso|day after tomorrow)\b/.test(lower)) {
    const d = new Date(referenceDate.getTime() + 2 * 86400_000);
    return { dueDateIso: toIstDateIso(d), dueDateSourceText: lower.match(/\b(parso|day after tomorrow)\b/)?.[0] ?? 'parso' };
  }

  // 4. Kal / Tomorrow
  if (/\b(kal|tomorrow)\b/.test(lower)) {
    const d = new Date(referenceDate.getTime() + 86400_000);
    return { dueDateIso: toIstDateIso(d), dueDateSourceText: lower.match(/\b(kal|tomorrow)\b/)?.[0] ?? 'kal' };
  }

  // 5. Aaj / Today / EOD / Sham tak
  if (/\b(aaj|today|eod|sham tak|shaam tak)\b/.test(lower)) {
    return {
      dueDateIso: toIstDateIso(referenceDate),
      dueDateSourceText: lower.match(/\b(aaj|today|eod|sham tak|shaam tak)\b/)?.[0] ?? 'aaj'
    };
  }

  // 6. Weekday names (including Hinglish: agle somvar, shukravar, next friday)
  const dayNames = Object.keys(WEEKDAY_MAP).join('|');
  const weekdayMatch = lower.match(new RegExp(`\\b(?:agle|next|is|this)?\\s*(${dayNames})\\b`));
  if (weekdayMatch) {
    const targetDay = WEEKDAY_MAP[weekdayMatch[1]];
    const currentDay = referenceDate.getUTCDay();
    let delta = (targetDay - currentDay + 7) % 7;
    if (delta === 0 || /\b(agle|next)\b/.test(weekdayMatch[0])) {
      delta = delta === 0 ? 7 : delta;
    }
    const d = new Date(referenceDate.getTime() + delta * 86400_000);
    return { dueDateIso: toIstDateIso(d), dueDateSourceText: weekdayMatch[0].trim() };
  }

  return { dueDateIso: null, dueDateSourceText: null };
}
