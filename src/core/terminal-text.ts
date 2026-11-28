const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ST_8BIT = String.fromCharCode(0x9c);

const CSI_RE = new RegExp(`(?:${ESC}\\[|\\u009b)[0-?]*[ -/]*[@-~]?`, 'g');
const OSC_RE = new RegExp(`(?:${ESC}\\]|\\u009d)[^${BEL}${ESC}\\u009c]*(?:${BEL}|${ESC}\\\\|${ST_8BIT})?`, 'g');
const DCS_STR_RE = new RegExp(
  `(?:${ESC}[PX^_]|[\\u0090\\u0098\\u009e\\u009f])[^${ESC}\\u009c]*(?:${ESC}\\\\|${ST_8BIT})?`,
  'g',
);
const BIDI_CONTROL_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;

function replaceControlCharsWithSpace(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    out += isControl ? ' ' : (input[i] ?? '');
  }
  return out;
}

export function sanitizeTerminalText(input: string): string {
  const stripped = input.replace(OSC_RE, '').replace(DCS_STR_RE, '').replace(CSI_RE, '').replace(BIDI_CONTROL_RE, '');
  return replaceControlCharsWithSpace(stripped).replace(/\s+/g, ' ').trim();
}

// Approximate East Asian Wide + Emoji presentation cell width (2 columns in modern terminals).
export function isFullWidthCodePoint(code: number): boolean {
  if (code < 0x1100) return false;
  return (
    code <= 0x115f ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0x3247 && code !== 0x303f) ||
    (code >= 0x3250 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0xa4c6) ||
    (code >= 0xa960 && code <= 0xa97c) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6b) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1b000 && code <= 0x1b001) ||
    (code >= 0x1f200 && code <= 0x1f251) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

export function codePointDisplayWidth(code: number): number {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return 0;
  if ((code >= 0x0300 && code <= 0x036f) || (code >= 0xfe00 && code <= 0xfe0f) || code === 0x200d) return 0;
  return isFullWidthCodePoint(code) ? 2 : 1;
}

export function displayWidthPlain(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    width += codePointDisplayWidth(code);
  }
  return width;
}

export function truncatePlainText(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (displayWidthPlain(text) <= maxWidth) return text;
  if (maxWidth <= 1) return '.';

  const ellipsis = '...';
  const targetWidth = maxWidth <= ellipsis.length ? maxWidth : maxWidth - ellipsis.length;
  let out = '';
  let currentWidth = 0;

  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    const chWidth = codePointDisplayWidth(code);
    if (currentWidth + chWidth > targetWidth) break;
    out += ch;
    currentWidth += chWidth;
  }

  return maxWidth <= ellipsis.length ? out : `${out}${ellipsis}`;
}
