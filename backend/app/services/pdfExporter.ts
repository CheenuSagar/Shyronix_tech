/**
 * Generates a valid single/multi-page PDF 1.4 binary buffer from plain text lines
 * with zero external dependencies.
 */
function escapePdfText(str: string): string {
  return str
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars = 88): string[] {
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

export function buildPdfBuffer(title: string, rawLines: string[]): Buffer {
  const wrappedLines: string[] = [title, '='.repeat(Math.min(60, title.length)), ''];
  for (const line of rawLines) {
    if (line.trim() === '') {
      wrappedLines.push('');
    } else {
      wrappedLines.push(...wrapLine(line, 88));
    }
  }

  const linesPerPage = 48;
  const pages: string[][] = [];
  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    pages.push(wrappedLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([title]);

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const pageObjIds: number[] = [];
  let nextId = 4;
  const contentObjects: Array<{ pageId: number; contentId: number; stream: string }> = [];

  for (const pageLines of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjIds.push(pageId);

    const ops: string[] = ['BT', '/F1 10 Tf', '50 760 Td', '14 TL'];
    pageLines.forEach((ln, idx) => {
      const escaped = escapePdfText(ln);
      if (idx === 0) {
        ops.push(`(${escaped}) Tj`);
      } else {
        ops.push(`T* (${escaped}) Tj`);
      }
    });
    ops.push('ET');
    const stream = ops.join('\n');
    contentObjects.push({ pageId, contentId, stream });
  }

  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  for (const item of contentObjects) {
    objects.push(
      `${item.pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${item.contentId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${item.contentId} 0 obj\n<< /Length ${Buffer.byteLength(item.stream, 'utf8')} >>\nstream\n${item.stream}\nendstream\nendobj\n`
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}
