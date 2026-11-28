import { codePointDisplayWidth, displayWidthPlain } from '../core/terminal-text.ts';

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CSI_ANY_STRIP_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const OSC_ANY_STRIP_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');

function wrapSgr(text: string, openCode: string, closeCode: string, color: boolean): string {
  if (!color || text.length === 0) return text;
  return `${ESC}[${openCode}m${text}${ESC}[${closeCode}m`;
}

export function bold(text: string, color: boolean): string {
  return wrapSgr(text, '1', '22', color);
}

export function dim(text: string, color: boolean): string {
  return wrapSgr(text, '2', '22', color);
}

export function red(text: string, color: boolean): string {
  return wrapSgr(text, '31', '39', color);
}

export function green(text: string, color: boolean): string {
  return wrapSgr(text, '32', '39', color);
}

export function yellow(text: string, color: boolean): string {
  return wrapSgr(text, '33', '39', color);
}

export function blue(text: string, color: boolean): string {
  return wrapSgr(text, '34', '39', color);
}

export function magenta(text: string, color: boolean): string {
  return wrapSgr(text, '35', '39', color);
}

export function cyan(text: string, color: boolean): string {
  return wrapSgr(text, '36', '39', color);
}

export function gray(text: string, color: boolean): string {
  return wrapSgr(text, '90', '39', color);
}

function sanitizeOsc8Url(rawUrl: string): string {
  let out = '';
  for (let i = 0; i < rawUrl.length; i += 1) {
    const code = rawUrl.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += rawUrl[i] ?? '';
  }
  return out;
}

export function formatOsc8Link(label: string, url: string, color: boolean): string {
  if (!color || url.length === 0) return label;
  const safeUrl = sanitizeOsc8Url(url);
  if (safeUrl.length === 0) return label;
  return `${ESC}]8;;${safeUrl}${ESC}\\${label}${ESC}]8;;${ESC}\\`;
}

export function stripAnsi(text: string): string {
  return text.replace(OSC_ANY_STRIP_RE, '').replace(CSI_ANY_STRIP_RE, '');
}

export function visibleWidth(text: string): number {
  return displayWidthPlain(stripAnsi(text));
}

export function truncateAnsi(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  const needsEllipsis = visibleWidth(text) > maxWidth;
  const limit = needsEllipsis && maxWidth > 3 ? maxWidth - 3 : maxWidth;
  let out = '';
  let width = 0;
  let idx = 0;
  let inOsc8 = false;
  let hasSgr = false;

  while (idx < text.length) {
    if (text[idx] === ESC) {
      if (text[idx + 1] === '[') {
        let j = idx + 2;
        while (j < text.length) {
          const c = text.charCodeAt(j);
          if (c >= 0x40 && c <= 0x7e) break;
          j += 1;
        }
        if (j < text.length) {
          const finalCh = text[j];
          // Always strip non-SGR CSI control sequences even when text fits within maxWidth.
          if (finalCh === 'm') {
            out += text.slice(idx, j + 1);
            hasSgr = true;
          }
          idx = j + 1;
          continue;
        }
        break;
      }
      if (text[idx + 1] === ']') {
        const stIdx = text.indexOf(`${ESC}\\`, idx + 2);
        const belIdx = text.indexOf(BEL, idx + 2);
        const endIdx = stIdx !== -1 && (belIdx === -1 || stIdx < belIdx) ? stIdx + 2 : belIdx !== -1 ? belIdx + 1 : -1;
        if (endIdx !== -1) {
          const seq = text.slice(idx, endIdx);
          if (seq.startsWith(`${ESC}]8;`)) {
            inOsc8 = !seq.startsWith(`${ESC}]8;;${ESC}\\`) && !seq.startsWith(`${ESC}]8;;${BEL}`);
            out += seq;
          }
          idx = endIdx;
          continue;
        }
        break;
      }
      idx += 1;
      continue;
    }

    const code = text.codePointAt(idx);
    if (code === undefined) break;
    const ch = String.fromCodePoint(code);
    const chWidth = codePointDisplayWidth(code);
    if (width + chWidth > limit) break;
    out += ch;
    width += chWidth;
    idx += ch.length;
  }

  if (inOsc8) out += `${ESC}]8;;${ESC}\\`;
  if (needsEllipsis && maxWidth > 3) out += '...';
  if (needsEllipsis && hasSgr) out += `${ESC}[39m${ESC}[22m`;
  return out;
}
