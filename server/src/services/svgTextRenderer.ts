import fs from 'fs';
import path from 'path';
import opentype from 'opentype.js';

/**
 * Serverless-safe SVG text-to-vector-path renderer powered by opentype.js and
 * bundled Liberation Sans fonts (api/fonts/*.ttf).
 *
 * Vercel / AWS Lambda Linux containers ship without system fonts or fontconfig,
 * which causes sharp/librsvg to render every SVG <text> tag as empty tofu boxes (□□□).
 * Converting text directly to SVG <path d="..."> vector outlines guarantees crisp,
 * readable typography everywhere with zero OS font dependencies.
 */

let regularFont: opentype.Font | null = null;
let boldFont: opentype.Font | null = null;
let fontsAttempted = false;

function loadFontFile(filename: string): opentype.Font | null {
  const candidates = [
    path.join(process.cwd(), 'api', 'fonts', filename),
    path.join('/var/task', 'api', 'fonts', filename),
    path.join(process.cwd(), 'server', 'assets', 'fonts', filename),
    path.join('/usr/share/fonts/truetype/liberation', filename),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const buf = fs.readFileSync(candidate);
        const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        return opentype.parse(arrayBuf);
      }
    } catch (err: any) {
      console.warn(`[svgTextRenderer] Failed to load font ${candidate}:`, err?.message);
    }
  }
  return null;
}

function getFonts(): { regular: opentype.Font | null; bold: opentype.Font | null } {
  if (!fontsAttempted) {
    fontsAttempted = true;
    regularFont = loadFontFile('LiberationSans-Regular.ttf');
    boldFont = loadFontFile('LiberationSans-Bold.ttf') || regularFont;
  }
  return { regular: regularFont, bold: boldFont };
}

/**
 * Sanitizes text to avoid .notdef tofu boxes when rendering via a Latin font.
 * Replaces common typographic symbols with crisp ASCII equivalents and removes
 * control/replacement characters.
 */
function sanitizeForFont(text: string, font: opentype.Font): string {
  const normalized = (text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g, '')
    .replace(/[•·]/g, '-')
    .replace(/[✓✔]/g, '[OK]')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...');

  let out = '';
  for (const ch of normalized) {
    if (ch === ' ' || ch === '\t') {
      out += ' ';
      continue;
    }
    const glyphIdx = font.charToGlyphIndex(ch);
    if (glyphIdx !== 0) {
      out += ch;
    }
  }
  return out;
}

export interface VectorTextOptions {
  x: number;
  y: number;
  size?: number;
  fill?: string;
  weight?: 'normal' | 'bold';
  align?: 'left' | 'center' | 'right';
  opacity?: number;
  maxWidth?: number;
  transform?: string;
}

/**
 * Renders a single line of text as an SVG <path> element.
 * Falls back gracefully to a safe <text> tag only if font files are unavailable.
 */
export function renderVectorText(text: string, opts: VectorTextOptions): string {
  const size = opts.size || 16;
  const fill = opts.fill || '#0f172a';
  const weight = opts.weight || 'normal';
  const align = opts.align || 'left';
  const opacityAttr = opts.opacity !== undefined ? ` opacity="${opts.opacity}"` : '';
  const transformAttr = opts.transform ? ` transform="${opts.transform}"` : '';

  const { regular, bold } = getFonts();
  const font = weight === 'bold' ? bold || regular : regular || bold;

  if (!font) {
    const escaped = (text || '').replace(/[<>&"]/g, ' ');
    const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
    return `<text x="${opts.x}" y="${opts.y}" font-family="sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${opacityAttr}${transformAttr}>${escaped}</text>`;
  }

  let safe = sanitizeForFont(text, font);
  if (!safe.trim()) return '';

  // Truncate cleanly if maxWidth is specified
  if (opts.maxWidth && opts.maxWidth > 0) {
    let width = font.getAdvanceWidth(safe, size);
    if (width > opts.maxWidth) {
      const ellipsis = '...';
      while (safe.length > 1 && font.getAdvanceWidth(safe + ellipsis, size) > opts.maxWidth) {
        safe = safe.slice(0, -1);
      }
      safe = safe.trimEnd() + ellipsis;
    }
  }

  const totalWidth = font.getAdvanceWidth(safe, size);
  let drawX = opts.x;
  if (align === 'center') drawX = opts.x - totalWidth / 2;
  else if (align === 'right') drawX = opts.x - totalWidth;

  const pathData = font.getPath(safe, drawX, opts.y, size).toPathData(1);
  if (!pathData) return '';

  return `<path d="${pathData}" fill="${fill}"${opacityAttr}${transformAttr} />`;
}

/**
 * Wraps plain text into lines that fit within `maxWidth` pixels for the chosen font & size.
 */
export function wrapTextToLines(
  text: string,
  size: number,
  maxWidth: number,
  maxLines: number,
  weight: 'normal' | 'bold' = 'normal'
): string[] {
  const { regular, bold } = getFonts();
  const font = weight === 'bold' ? bold || regular : regular || bold;

  const rawLines = (text || '').replace(/\r\n/g, '\n').split('\n');
  const wrapped: string[] = [];

  for (const rawLine of rawLines) {
    if (wrapped.length >= maxLines) break;
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (wrapped.length > 0 && wrapped[wrapped.length - 1] !== '') {
        wrapped.push('');
      }
      continue;
    }

    if (!font) {
      const approxChars = Math.max(20, Math.floor(maxWidth / (size * 0.56)));
      for (let i = 0; i < trimmed.length && wrapped.length < maxLines; i += approxChars) {
        wrapped.push(trimmed.slice(i, i + approxChars));
      }
      continue;
    }

    const safe = sanitizeForFont(trimmed, font).replace(/\s+/g, ' ').trim();
    if (!safe) continue;

    const words = safe.split(' ');
    let current = '';

    for (const word of words) {
      if (wrapped.length >= maxLines) break;
      const candidate = current ? `${current} ${word}` : word;
      if (font.getAdvanceWidth(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          wrapped.push(current);
          if (wrapped.length >= maxLines) {
            current = '';
            break;
          }
        }
        // Handle single very long word
        if (font.getAdvanceWidth(word, size) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.getAdvanceWidth(chunk + ch, size) > maxWidth && chunk) {
              wrapped.push(chunk);
              if (wrapped.length >= maxLines) {
                chunk = '';
                break;
              }
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }

    if (current && wrapped.length < maxLines) {
      wrapped.push(current);
    }
  }

  return wrapped;
}

/**
 * Generates a complete crisp document preview card SVG (800x600) with zero <text> tags.
 * Safe on Vercel / AWS Lambda containers with zero system fonts.
 */
export function buildPreviewCardSvg(options: {
  title: string;
  subtitle?: string;
  badge?: string;
  lines: string[];
  footerText?: string;
}): string {
  const width = 800;
  const height = 600;
  const titleEl = renderVectorText(options.title || 'Document', {
    x: 70,
    y: 84,
    size: 20,
    fill: '#ffffff',
    weight: 'bold',
    maxWidth: 530,
  });
  const badgeEl = renderVectorText(options.badge || 'READY', {
    x: 730,
    y: 82,
    size: 13,
    fill: '#34d399',
    weight: 'bold',
    align: 'right',
  });
  const subtitleEl = options.subtitle
    ? renderVectorText(options.subtitle, {
        x: 70,
        y: 146,
        size: 13,
        fill: '#64748b',
        maxWidth: 660,
      })
    : '';

  const startY = options.subtitle ? 182 : 165;
  const bodyText = (options.lines || []).join('\n');
  const wrappedLines = wrapTextToLines(bodyText, 14, 650, 11, 'normal');

  const lineEls =
    wrappedLines.length > 0
      ? wrappedLines
          .map((line, idx) =>
            line
              ? renderVectorText(line, {
                  x: 70,
                  y: startY + idx * 25,
                  size: 14,
                  fill: '#334155',
                  maxWidth: 660,
                })
              : ''
          )
          .join('\n')
      : renderVectorText('Document processed cleanly and ready to download.', {
          x: 70,
          y: startY + 20,
          size: 15,
          fill: '#475569',
          maxWidth: 660,
        });

  const footerEl = renderVectorText(options.footerText || '[OK] DocuMorph Verified', {
    x: 185,
    y: 503,
    size: 13,
    fill: '#34d399',
    weight: 'bold',
    align: 'center',
  });

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <rect width="100%" height="100%" fill="#f8fafc"/>
  <rect x="40" y="40" width="720" height="520" rx="16" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
  <path d="M 56 40 L 744 40 Q 760 40 760 56 L 760 110 L 40 110 L 40 56 Q 40 40 56 40 Z" fill="#0f172a"/>
  ${titleEl}
  ${badgeEl}
  ${subtitleEl}
  <line x1="70" y1="${options.subtitle ? 158 : 138}" x2="730" y2="${options.subtitle ? 158 : 138}" stroke="#e2e8f0" stroke-width="1"/>
  ${lineEls}
  <rect x="70" y="480" width="230" height="36" rx="8" fill="#0f172a"/>
  ${footerEl}
</svg>`;
}

/**
 * Generates a vector-outlined rotated watermark SVG for PNG images (zero <text> tags).
 */
export function buildWatermarkSvg(options: {
  width: number;
  height: number;
  text: string;
  opacity: number;
  fontSize: number;
  color: string;
}): string {
  const { width, height, text, opacity, fontSize, color } = options;
  const cx = width / 2;
  const cy = height / 2;

  const pathEl = renderVectorText(text || 'CONFIDENTIAL', {
    x: cx,
    y: cy + fontSize * 0.32,
    size: fontSize,
    fill: color || '#e11d48',
    weight: 'bold',
    align: 'center',
    opacity,
    maxWidth: Math.max(width, height) * 0.85,
    transform: `rotate(-32 ${cx} ${cy})`,
  });

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  ${pathEl}
</svg>`;
}
