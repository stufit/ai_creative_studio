import { RenderError } from './errors';

/**
 * Text overlays (on-screen text, legal disclosures, CTA).
 *
 * FFmpeg is NOT asked to draw text: Homebrew/minimal builds ship without libfreetype/libass, so `drawtext` and
 * `subtitles` do not exist there. Each text block is rasterised here to a transparent PNG (sharp → libvips → Pango +
 * HarfBuzz + fontconfig, which shapes Hangul and finds system fonts) and FFmpeg only composites it with `overlay`.
 */

/** Fractions of the frame reserved for platform UI; text never enters them. */
export interface SafeZone { top: number; bottom: number; left: number; right: number }

/**
 * Safe zones by `EditSpec.safeZoneProfile`.
 * `shorts-reels-v1`: YouTube Shorts / Instagram Reels at 9:16. The top 14 % holds the status bar, search and
 * channel/audio chips; the bottom 20 % holds the caption, account row and progress bar; the sides keep text clear of
 * the right-hand action rail (like/comment/share) and keep centred text optically centred.
 */
export const SAFE_ZONES: Readonly<Record<string, SafeZone>> = {
  'shorts-reels-v1': { top: 0.14, bottom: 0.2, left: 0.12, right: 0.12 },
};

export interface PixelRect { x: number; y: number; width: number; height: number }

/** The drawable rectangle of a profile in pixels (edges rounded inwards to even coordinates). */
export function safeZoneRect(profile: string, width: number, height: number): PixelRect {
  const z = SAFE_ZONES[profile];
  if (!z) throw new RenderError('INVALID_SPEC', `Unknown safe-zone profile "${profile}"`, Object.keys(SAFE_ZONES));
  const evenUp = (n: number): number => Math.ceil(n / 2) * 2;
  const evenDown = (n: number): number => Math.floor(n / 2) * 2;
  const x = evenUp(width * z.left), y = evenUp(height * z.top);
  return { x, y, width: evenDown(width * (1 - z.right)) - x, height: evenDown(height * (1 - z.bottom)) - y };
}

export interface FontOptions {
  /** Pango family list, first match wins. Default {@link DEFAULT_FONT_FAMILY}. */
  family?: string;
  /** Absolute path of a font file to load in addition to the system fonts (use with `family` set to its family name). */
  fontFile?: string;
  /** Pango weight keyword. Default `Bold`. */
  weight?: string;
}
/** Korean-capable families: macOS, then common Linux/Windows fonts, then whatever fontconfig calls sans-serif. */
export const DEFAULT_FONT_FAMILY = 'Apple SD Gothic Neo, Noto Sans CJK KR, Noto Sans KR, NanumGothic, Malgun Gothic, sans-serif';

export type TextOverlayKind = 'disclosure' | 'caption' | 'cta';
export interface TextOverlay extends PixelRect {
  kind: TextOverlayKind;
  /** Index into the ordered clip list, or null for an overlay shown during the whole video. */
  clipIndex: number | null;
  text: string;
  /** Straight-alpha RGBA PNG of exactly `width`×`height`. */
  png: Buffer;
}

interface BlockStyle { fontPx: number; minFontPx: number; color: string; background: string; padX: number; padY: number; radius: number; maxHeightFraction: number }
/** Sizes are for a 1920-px-high frame and scale with the frame height. */
const STYLES: Readonly<Record<TextOverlayKind, BlockStyle>> = {
  disclosure: { fontPx: 40, minFontPx: 30, color: '#FFFFFF', background: 'rgba(0,0,0,0.62)', padX: 24, padY: 14, radius: 14, maxHeightFraction: 0.12 },
  caption: { fontPx: 64, minFontPx: 40, color: '#FFFFFF', background: 'rgba(0,0,0,0.55)', padX: 32, padY: 22, radius: 24, maxHeightFraction: 0.3 },
  cta: { fontPx: 56, minFontPx: 40, color: '#111111', background: 'rgba(255,255,255,0.96)', padX: 56, padY: 26, radius: 9999, maxHeightFraction: 0.1 },
};
const STACK_GAP_PX = 24;

/** Text is data: control characters are dropped and Pango markup metacharacters are escaped. */
export function escapePangoText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type Sharp = typeof import('sharp').default;
let sharpModule: Promise<Sharp> | undefined;
/** sharp is loaded on first use so that importing `@acs/render` (e.g. for `MockRenderer`) never loads the native module. */
function loadSharp(): Promise<Sharp> {
  sharpModule ??= import('sharp').then((m) => m.default ?? (m as unknown as Sharp));
  return sharpModule;
}

async function rasteriseBlock(text: string, kind: TextOverlayKind, maxWidth: number, frameHeight: number, fonts: FontOptions): Promise<{ png: Buffer; width: number; height: number }> {
  const sharp = await loadSharp();
  const st = STYLES[kind];
  const scale = frameHeight / 1920;
  const px = (n: number): number => Math.max(1, Math.round(n * scale));
  const padX = px(st.padX), padY = px(st.padY);
  const maxHeight = Math.floor(frameHeight * st.maxHeightFraction);
  const family = fonts.family ?? DEFAULT_FONT_FAMILY, weight = fonts.weight ?? 'Bold';
  const markup = `<span foreground="${st.color}">${escapePangoText(text)}</span>`;

  // Shrink in 10 % steps until the block fits; below the minimum size the text is no longer legible → hard error.
  for (let font = px(st.fontPx); font >= px(st.minFontPx); font = Math.floor(font * 0.9)) {
    const { data, info } = await sharp({
      text: { text: markup, font: `${family} ${weight} ${font}`, ...(fonts.fontFile ? { fontfile: fonts.fontFile } : {}), width: maxWidth - 2 * padX, dpi: 72, align: 'centre', rgba: true, wrap: 'word-char', spacing: Math.round(font * 0.22) },
    }).png().toBuffer({ resolveWithObject: true });
    // Even box sizes keep the overlay aligned with 4:2:0 chroma.
    const width = Math.ceil((info.width + 2 * padX) / 2) * 2, height = Math.ceil((info.height + 2 * padY) / 2) * 2;
    if (width > maxWidth || height > maxHeight) continue;
    const radius = Math.min(px(st.radius), Math.floor(height / 2));
    const panel = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="${st.background}"/></svg>`);
    const png = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: panel, left: 0, top: 0 }, { input: data, left: Math.floor((width - info.width) / 2), top: Math.floor((height - info.height) / 2) }])
      .png().toBuffer();
    return { png, width, height };
  }
  throw new RenderError('TEXT_OVERFLOW', `${kind} text does not fit the safe zone at a legible size (${[...text].length} characters)`);
}

export interface TextLayoutInput {
  width: number; height: number; safeZoneProfile: string;
  /** On-screen text per clip, in timeline order. */
  clipTexts: readonly string[];
  disclosures: readonly string[];
  cta: string | null;
  fonts?: FontOptions;
}

/**
 * Lay out and rasterise every text block of a render.
 *
 *  - Disclosures: one panel pinned to the top edge of the safe zone for the WHOLE video (`clipIndex: null`).
 *  - On-screen text: a caption panel sitting on the bottom edge of the safe zone during its clip.
 *  - CTA: a button on the bottom edge of the safe zone. The engine sets `cta.text` to the CTA scene's on-screen text,
 *    so a clip whose text equals the CTA text shows the button instead of a duplicate caption. When no clip carries
 *    the CTA text, the button is shown during the last clip, under that clip's caption.
 *
 * Every rectangle returned lies inside the safe zone and the blocks never overlap; otherwise TEXT_OVERFLOW is thrown.
 */
export async function rasteriseTextOverlays(i: TextLayoutInput): Promise<TextOverlay[]> {
  const zone = safeZoneRect(i.safeZoneProfile, i.width, i.height);
  const fonts = i.fonts ?? {};
  const out: TextOverlay[] = [];
  const centreX = (w: number): number => zone.x + Math.floor((zone.width - w) / 4) * 2;
  const gap = Math.max(2, Math.round((STACK_GAP_PX * i.height) / 1920 / 2) * 2);
  const zoneBottom = zone.y + zone.height;

  let topLimit = zone.y;
  const disclosureText = i.disclosures.map((d) => d.trim()).filter(Boolean).join('\n');
  if (disclosureText) {
    const b = await rasteriseBlock(disclosureText, 'disclosure', zone.width, i.height, fonts);
    out.push({ kind: 'disclosure', clipIndex: null, text: disclosureText, x: centreX(b.width), y: zone.y, ...b });
    topLimit = zone.y + b.height + gap;
  }

  const cta = i.cta?.trim() ?? '';
  const ctaClipExists = cta !== '' && i.clipTexts.some((t) => t.trim() === cta);
  for (const [clipIndex, raw] of i.clipTexts.entries()) {
    const caption = raw.trim();
    const captionIsCta = cta !== '' && caption === cta;
    const showCta = captionIsCta || (cta !== '' && !ctaClipExists && clipIndex === i.clipTexts.length - 1);
    let bottom = zoneBottom;
    if (showCta) {
      const b = await rasteriseBlock(cta, 'cta', zone.width, i.height, fonts);
      out.push({ kind: 'cta', clipIndex, text: cta, x: centreX(b.width), y: bottom - b.height, ...b });
      bottom -= b.height + gap;
    }
    if (caption && !captionIsCta) {
      const b = await rasteriseBlock(caption, 'caption', zone.width, i.height, fonts);
      out.push({ kind: 'caption', clipIndex, text: caption, x: centreX(b.width), y: bottom - b.height, ...b });
      bottom -= b.height + gap;
    }
    if (bottom + gap < topLimit) throw new RenderError('TEXT_OVERFLOW', `Text blocks of clip ${clipIndex} collide with the disclosure panel`);
  }
  return out;
}
