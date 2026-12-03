import { codePointDisplayWidth, displayWidthPlain } from '../core/terminal-text.ts';
import type { AnsiColorMode } from '../types.ts';

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CSI_ANY_STRIP_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const OSC_ANY_STRIP_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');

export type ColorInput = boolean | AnsiColorMode;

function normalizeColorMode(color: ColorInput): AnsiColorMode {
  if (color === false || color === 'none') return 'none';
  if (color === 'truecolor') return 'truecolor';
  return 'ansi16';
}

export function resolveRenderColorMode(color?: boolean, colorMode?: AnsiColorMode): AnsiColorMode {
  if (color === false) return 'none';
  if (colorMode !== undefined) return colorMode;
  return 'ansi16';
}

function wrapSgr(text: string, openCode: string, closeCode: string, color: ColorInput): string {
  if (normalizeColorMode(color) === 'none' || text.length === 0) return text;
  return `${ESC}[${openCode}m${text}${ESC}[${closeCode}m`;
}

// Foreground helpers always close with SGR 39 (never SGR 0) so Kimi Code's outer chalk.hex(colors.text)
// cleanly restores theme text color between tokens.
function wrapFg(text: string, ansi16Code: string, truecolorCode: string, color: ColorInput): string {
  const mode = normalizeColorMode(color);
  if (mode === 'none' || text.length === 0) return text;
  const open = mode === 'truecolor' ? truecolorCode : ansi16Code;
  return `${ESC}[${open}m${text}${ESC}[39m`;
}

export function bold(text: string, color: ColorInput): string {
  return wrapSgr(text, '1', '22', color);
}

export function dim(text: string, color: ColorInput): string {
  return wrapSgr(text, '2', '22', color);
}

export function red(text: string, color: ColorInput): string {
  return wrapFg(text, '91', '38;2;248;113;113', color);
}

export function green(text: string, color: ColorInput): string {
  return wrapFg(text, '92', '38;2;74;222;128', color);
}

export function yellow(text: string, color: ColorInput): string {
  return wrapFg(text, '93', '38;2;250;204;21', color);
}

export function blue(text: string, color: ColorInput): string {
  return wrapFg(text, '94', '38;2;96;165;250', color);
}

export function magenta(text: string, color: ColorInput): string {
  return wrapFg(text, '95', '38;2;192;132;252', color);
}

export function cyan(text: string, color: ColorInput): string {
  return wrapFg(text, '96', '38;2;56;189;248', color);
}

export function white(text: string, color: ColorInput): string {
  return wrapFg(text, '97', '38;2;241;245;249', color);
}

export function gray(text: string, color: ColorInput): string {
  return wrapFg(text, '90', '38;2;148;163;184', color);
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

export function formatOsc8Link(label: string, url: string, color: ColorInput): string {
  if (normalizeColorMode(color) === 'none' || url.length === 0) return label;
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
