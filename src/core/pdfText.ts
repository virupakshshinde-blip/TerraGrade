// Text in any script for the PDFs. Their built-in fonts only know Latin letters, so Hindi, Punjabi, Marathi and the
// rest go in as a sharp picture, drawn by the browser with the device's own fonts.
import type { jsPDF } from 'jspdf';

/** The PDF's built-in fonts have no rupee sign or other non-Latin symbols: spell them out. */
export function pdfSafe(t: string): string {
  return t.replace(/₹\s?/g, 'Rs ').replace(/[≈]/g, '~').replace(/[→]/g, '->').replace(/[^\x00-\xff–—‘’“”•…€™·³²±÷°]/g, '?');
}

const K = 12; // dots per mm
const FONTS = '"Noto Sans", "Noto Sans Devanagari", "Noto Sans Gurmukhi", "Nirmala UI", system-ui, sans-serif';
const plain = (t: string) => { const s = pdfSafe(t); return !s.includes('?') || s === t; };
const px = (doc: jsPDF) => ((doc.getFontSize() * 25.4) / 72) * K;
const font = (doc: jsPDF) => `${doc.getFont().fontStyle === 'bold' ? '600' : '400'} ${px(doc)}px ${FONTS}`;

export interface PutOptions { align?: 'left' | 'right' | 'center'; maxW?: number; /** keep to one line, squeezed into maxW */ oneLine?: boolean }

/** Write text at the baseline (x, y), wrapped at maxW mm. Returns the height used, in mm. */
export function put(doc: jsPDF, t: string, x: number, y: number, { align = 'left', maxW = 1e4, oneLine = false }: PutOptions = {}): number {
  if (plain(t)) {
    const safe = pdfSafe(t), lh = doc.getFontSize() * 0.42;
    const lines = oneLine ? [safe] : (doc.splitTextToSize(safe, maxW) as string[]);
    doc.text(lines, x, y, { align });
    return lines.length * lh;
  }
  const lh = doc.getFontSize() * 0.47, size = px(doc); // these scripts have marks above and below the line
  const cv = document.createElement('canvas'), cx = cv.getContext('2d')!;
  cx.font = font(doc);
  const lines: string[] = [];
  for (const para of t.split('\n')) {
    if (oneLine) { lines.push(para); continue; }
    let line = '';
    for (const w of para.split(/\s+/)) { const q = line ? `${line} ${w}` : w; if (line && cx.measureText(q).width > maxW * K) { lines.push(line); line = w; } else line = q; }
    lines.push(line);
  }
  const w = Math.min(maxW * K, Math.max(...lines.map((l) => cx.measureText(l).width)));
  const top = size * 1.15; // baseline of the first line, below the top of the picture
  cv.width = Math.ceil(w) + 2; cv.height = Math.ceil((lines.length - 1) * lh * K + top + size * 0.45);
  cx.font = font(doc); cx.fillStyle = doc.getTextColor(); cx.textAlign = align;
  const at = align === 'left' ? 0 : align === 'right' ? w : w / 2;
  lines.forEach((l, n) => cx.fillText(l, at, top + n * lh * K, maxW * K));
  const W = cv.width / K;
  doc.addImage(cv.toDataURL('image/png'), 'PNG', align === 'left' ? x : align === 'right' ? x - W : x - W / 2, y - top / K, W, cv.height / K);
  return lines.length * lh;
}

/** Width of one line in mm. */
export function textWidth(doc: jsPDF, t: string): number {
  if (plain(t)) return doc.getTextWidth(pdfSafe(t));
  const cx = document.createElement('canvas').getContext('2d')!;
  cx.font = font(doc);
  return cx.measureText(t).width / K;
}
