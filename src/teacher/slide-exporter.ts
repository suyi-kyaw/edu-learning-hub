import JSZip from 'jszip';

export interface SlideElementLike {
  id?: string;
  type?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  text?: string;
  fontSize?: number;
  color?: string;
  bgColor?: string;
  align?: string;
  bold?: boolean;
  italic?: boolean;
  src?: string;
  shapeKind?: string;
}

export interface InkStrokeLike {
  color?: string;
  width?: number;
  opacity?: number;
  points?: Array<{ x: number; y: number }>;
}

export interface SlideRecordLike {
  id?: string;
  layout?: string;
  accentTheme?: string;
  bgColor?: string;
  kicker?: string;
  title?: string;
  chinese?: string;
  pinyin?: string;
  meaning?: string;
  bullets?: string[];
  note?: string;
  speakerNotes?: string;
  typedNotes?: string;
  elements?: SlideElementLike[];
  inkStrokes?: InkStrokeLike[];
}

export interface DeckRecordLike {
  id?: string;
  title?: string;
  level?: string;
  templateLevel?: string;
  subject?: string;
  lessonId?: string;
  lessonTitle?: string;
  ownerName?: string;
  slides?: SlideRecordLike[];
  slidesJson?: string;
}

const SLIDE_W = 1280;
const SLIDE_H = 720;

const THEME_PALETTES: Record<
  string,
  { bgTop: string; bgBottom: string; surface: string; ink: string; muted: string; accent: string; chinese: string }
> = {
  'jade-studio': {
    bgTop: '#f0fdf9',
    bgBottom: '#ffffff',
    surface: '#ffffff',
    ink: '#0f172a',
    muted: '#475569',
    accent: '#0f766e',
    chinese: '#0f172a'
  },
  'ivory-editorial': {
    bgTop: '#fffaf3',
    bgBottom: '#ffffff',
    surface: '#fffbf5',
    ink: '#1e293b',
    muted: '#64748b',
    accent: '#b45309',
    chinese: '#9a3412'
  },
  'ink-slate': {
    bgTop: '#0f172a',
    bgBottom: '#1e293b',
    surface: '#1e293b',
    ink: '#f8fafc',
    muted: '#cbd5e1',
    accent: '#2dd4bf',
    chinese: '#fde68a'
  },
  'terracotta-warm': {
    bgTop: '#fff5f2',
    bgBottom: '#ffffff',
    surface: '#ffffff',
    ink: '#1e293b',
    muted: '#64748b',
    accent: '#c2410c',
    chinese: '#9a3412'
  },
  'sky-classroom': {
    bgTop: '#f0f9ff',
    bgBottom: '#ffffff',
    surface: '#ffffff',
    ink: '#0f172a',
    muted: '#475569',
    accent: '#0369a1',
    chinese: '#0c4a6e'
  },
  'midnight-classic': {
    bgTop: '#111827',
    bgBottom: '#1f2937',
    surface: '#1f2937',
    ink: '#f9fafb',
    muted: '#d1d5db',
    accent: '#f59e0b',
    chinese: '#fde68a'
  }
};

function getThemePalette(themeKey?: string) {
  const key = String(themeKey || '').trim().toLowerCase();
  return THEME_PALETTES[key] || THEME_PALETTES['jade-studio'];
}

export function parseDeckSlides(deck: DeckRecordLike): SlideRecordLike[] {
  if (Array.isArray(deck.slides)) return deck.slides;
  if (typeof deck.slidesJson === 'string' && deck.slidesJson.trim()) {
    try {
      const parsed = JSON.parse(deck.slidesJson);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

function safeFilename(raw: string, ext: string): string {
  const clean = String(raw || 'teaching-slides')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 96)
    .trim();
  const base = clean || 'teaching-slides';
  const lowExt = ext.toLowerCase();
  return base.toLowerCase().endsWith('.' + lowExt) ? base : `${base}.${lowExt}`;
}

function loadImageForCanvas(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const clean = String(src || '').trim();
    if (!clean) {
      resolve(null);
      return;
    }
    const img = new Image();
    let done = false;
    const finish = (val: HTMLImageElement | null) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 4500);
    if (!/^data:/i.test(clean) && !/^blob:/i.test(clean)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      clearTimeout(timer);
      finish(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = clean;
  });
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = String(text || '').replace(/\r/g, '').split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of Array.from(para)) {
      const candidate = current + ch;
      if (current && ctx.measureText(candidate).width > maxWidth) {
        // Prefer breaking at spaces when ASCII words exist
        const lastSpace = current.lastIndexOf(' ');
        if (lastSpace > Math.floor(current.length * 0.45) && !/[\u4e00-\u9fa5]/.test(ch)) {
          lines.push(current.slice(0, lastSpace));
          current = current.slice(lastSpace + 1) + ch;
        } else {
          lines.push(current);
          current = ch;
        }
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: { fontSize: number; color: string; align?: string; bold?: boolean; italic?: boolean; lineHeight?: number; fontFamily?: string }
): void {
  const fontSize = Math.max(11, Math.min(140, Number(opts.fontSize) || 24));
  const lineHeight = Math.round(fontSize * (opts.lineHeight || 1.32));
  const family =
    opts.fontFamily ||
    '"Plus Jakarta Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.save();
  ctx.font = `${opts.italic ? 'italic ' : ''}${opts.bold ? '700 ' : '500 '}${fontSize}px ${family}`;
  ctx.fillStyle = opts.color || '#0f172a';
  ctx.textBaseline = 'top';
  const align = String(opts.align || 'left').toLowerCase();
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
  const drawX = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
  const lines = wrapTextLines(ctx, text, Math.max(40, w));
  let curY = y;
  for (const line of lines) {
    if (curY + lineHeight > y + h + 8) break;
    if (line) ctx.fillText(line, drawX, curY);
    curY += lineHeight;
  }
  ctx.restore();
}

async function renderSlideToCanvas(
  slide: SlideRecordLike,
  index: number,
  total: number,
  deck: DeckRecordLike,
  options?: { includeNotes?: boolean }
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = SLIDE_W;
  canvas.height = SLIDE_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const palette = getThemePalette(slide.accentTheme);
  const customBg = String(slide.bgColor || '').trim();
  if (customBg && customBg !== 'transparent') {
    ctx.fillStyle = customBg;
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, SLIDE_H);
    grad.addColorStop(0, palette.bgTop);
    grad.addColorStop(1, palette.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
  }

  // Subtle editorial top hairline & deck metadata footer
  ctx.fillStyle = palette.accent;
  ctx.fillRect(0, 0, SLIDE_W, 6);

  const elements = Array.isArray(slide.elements) ? slide.elements : [];
  if (elements.length > 0) {
    for (const el of elements) {
      if (!el || typeof el !== 'object') continue;
      const ex = ((Number(el.x) || 0) / 100) * SLIDE_W;
      const ey = ((Number(el.y) || 0) / 100) * SLIDE_H;
      const ew = ((Number(el.w) || 20) / 100) * SLIDE_W;
      const eh = ((Number(el.h) || 12) / 100) * SLIDE_H;
      const kind = String(el.type || 'textbox').toLowerCase();

      if (el.bgColor && el.bgColor !== 'transparent') {
        ctx.save();
        ctx.fillStyle = el.bgColor;
        if (el.shapeKind === 'circle' || kind === 'circle') {
          ctx.beginPath();
          ctx.ellipse(ex + ew / 2, ey + eh / 2, Math.max(2, ew / 2), Math.max(2, eh / 2), 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(ex, ey, ew, eh);
        }
        ctx.restore();
      }

      if (kind === 'image' && el.src) {
        const img = await loadImageForCanvas(el.src);
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const ratio = Math.min(ew / img.naturalWidth, eh / img.naturalHeight);
          const dw = img.naturalWidth * ratio;
          const dh = img.naturalHeight * ratio;
          const dx = ex + (ew - dw) / 2;
          const dy = ey + (eh - dh) / 2;
          ctx.drawImage(img, dx, dy, dw, dh);
        } else {
          ctx.save();
          ctx.strokeStyle = '#cbd5e1';
          ctx.strokeRect(ex, ey, ew, eh);
          ctx.restore();
        }
      } else if (kind === 'line') {
        ctx.save();
        ctx.strokeStyle = el.color || palette.accent;
        ctx.lineWidth = Math.max(2, Number(el.fontSize) || 3);
        ctx.beginPath();
        ctx.moveTo(ex, ey + eh / 2);
        ctx.lineTo(ex + ew, ey + eh / 2);
        ctx.stroke();
        ctx.restore();
      } else if (el.text) {
        const scaledFont = Math.round(((Number(el.fontSize) || 22) * SLIDE_W) / 960);
        drawWrappedText(ctx, el.text, ex + 8, ey + 6, Math.max(24, ew - 16), Math.max(24, eh - 12), {
          fontSize: scaledFont,
          color: el.color || palette.ink,
          align: el.align || 'left',
          bold: Boolean(el.bold),
          italic: Boolean(el.italic)
        });
      }
    }
  } else {
    // Structured template fallback rendering
    let curY = 56;
    if (slide.kicker) {
      drawWrappedText(ctx, slide.kicker, 72, curY, SLIDE_W - 144, 40, {
        fontSize: 20,
        color: palette.accent,
        bold: true
      });
      curY += 38;
    }
    if (slide.title) {
      drawWrappedText(ctx, slide.title, 72, curY, SLIDE_W - 144, 96, {
        fontSize: 44,
        color: palette.ink,
        bold: true
      });
      curY += 74;
    }
    if (slide.chinese) {
      drawWrappedText(ctx, slide.chinese, 72, curY, SLIDE_W - 144, 130, {
        fontSize: 64,
        color: palette.chinese,
        bold: true,
        fontFamily: '"Noto Serif SC", "KaiTi", "STKaiti", serif'
      });
      curY += 96;
    }
    if (slide.pinyin) {
      drawWrappedText(ctx, slide.pinyin, 72, curY, SLIDE_W - 144, 52, {
        fontSize: 28,
        color: palette.accent,
        bold: true
      });
      curY += 46;
    }
    if (slide.meaning) {
      drawWrappedText(ctx, slide.meaning, 72, curY, SLIDE_W - 144, 70, {
        fontSize: 26,
        color: palette.muted
      });
      curY += 54;
    }
    if (Array.isArray(slide.bullets) && slide.bullets.length) {
      const bulletText = slide.bullets.map((b) => `•  ${String(b || '').trim()}`).filter(Boolean).join('\n');
      drawWrappedText(ctx, bulletText, 76, curY + 6, SLIDE_W - 152, SLIDE_H - curY - 96, {
        fontSize: 25,
        color: palette.ink,
        lineHeight: 1.5
      });
    }
    if (slide.note) {
      drawWrappedText(ctx, slide.note, 72, SLIDE_H - 96, SLIDE_W - 144, 48, {
        fontSize: 18,
        color: palette.muted,
        italic: true
      });
    }
  }

  // Freehand teacher ink strokes
  if (Array.isArray(slide.inkStrokes)) {
    for (const stroke of slide.inkStrokes) {
      if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = stroke.color || '#ea580c';
      ctx.lineWidth = Math.max(1.5, Number(stroke.width) || 3);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = Number.isFinite(Number(stroke.opacity)) ? Math.max(0.1, Math.min(1, Number(stroke.opacity))) : 1;
      ctx.beginPath();
      const first = stroke.points[0];
      ctx.moveTo(first.x <= 1 ? first.x * SLIDE_W : first.x, first.y <= 1 ? first.y * SLIDE_H : first.y);
      for (let i = 1; i < stroke.points.length; i++) {
        const pt = stroke.points[i];
        ctx.lineTo(pt.x <= 1 ? pt.x * SLIDE_W : pt.x, pt.y <= 1 ? pt.y * SLIDE_H : pt.y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // Optional live typed notes strip
  if (options?.includeNotes && (slide.typedNotes || slide.speakerNotes)) {
    const noteBody = String(slide.typedNotes || slide.speakerNotes || '').trim();
    if (noteBody) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.06)';
      ctx.fillRect(48, SLIDE_H - 92, SLIDE_W - 96, 52);
      drawWrappedText(ctx, `Notes: ${noteBody}`, 60, SLIDE_H - 84, SLIDE_W - 120, 40, {
        fontSize: 15,
        color: palette.muted
      });
      ctx.restore();
    }
  }

  // Clean slide footer
  ctx.save();
  ctx.font = '600 14px "Plus Jakarta Sans", "Noto Sans SC", sans-serif';
  ctx.fillStyle = palette.muted;
  ctx.textBaseline = 'bottom';
  const leftFooter = [deck.lessonTitle || deck.title || 'Teaching Slides', deck.level || deck.templateLevel || '']
    .filter(Boolean)
    .join(' · ');
  ctx.textAlign = 'left';
  ctx.fillText(leftFooter, 36, SLIDE_H - 16);
  ctx.textAlign = 'right';
  ctx.fillText(`${index + 1} / ${total}`, SLIDE_W - 36, SLIDE_H - 16);
  ctx.restore();

  return canvas;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = String(dataUrl.split(',')[1] || '');
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeUtf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function buildPdfFromJpegs(pages: Array<{ bytes: Uint8Array; width: number; height: number }>): Blob {
  // 16:9 landscape page dimensions in points: 842 x 473.625 pt
  const pageW = 842;
  const pageH = 473.625;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let cursor = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const pushStr = (s: string) => pushBytes(encodeUtf8Bytes(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageObjIds: number[] = [];
  let nextId = 3; // 1 = Catalog, 2 = Pages

  const deferredObjects: Array<{ id: number; body: Uint8Array[] }> = [];

  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const imgId = nextId++;
    const contentId = nextId++;
    const pageId = nextId++;
    pageObjIds.push(pageId);

    const imgHeader = encodeUtf8Bytes(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`
    );
    const imgFooter = encodeUtf8Bytes('\nendstream\nendobj\n');
    deferredObjects.push({ id: imgId, body: [imgHeader, pg.bytes, imgFooter] });

    const drawCmd = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
    const drawBytes = encodeUtf8Bytes(drawCmd);
    const contentObj = encodeUtf8Bytes(
      `${contentId} 0 obj\n<< /Length ${drawBytes.length} >>\nstream\n${drawCmd}endstream\nendobj\n`
    );
    deferredObjects.push({ id: contentId, body: [contentObj] });

    const pageObj = encodeUtf8Bytes(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
    deferredObjects.push({ id: pageId, body: [pageObj] });
  }

  // Emit 1 (Catalog) & 2 (Pages) first, then sorted deferred objects by ID
  offsets[1] = cursor;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = cursor;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`);

  deferredObjects.sort((a, b) => a.id - b.id);
  for (const obj of deferredObjects) {
    offsets[obj.id] = cursor;
    for (const part of obj.body) {
      pushBytes(part);
    }
  }

  const xrefStart = cursor;
  const totalObjs = nextId;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let id = 1; id < totalObjs; id++) {
    const off = String(offsets[id] || 0).padStart(10, '0');
    xref += `${off} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  pushStr(xref);

  const combined = new Uint8Array(cursor);
  let writeAt = 0;
  for (const c of chunks) {
    combined.set(c, writeAt);
    writeAt += c.length;
  }
  return new Blob([combined], { type: 'application/pdf' });
}

export async function exportDeckToPdfBlob(
  deck: DeckRecordLike,
  options?: { includeNotes?: boolean }
): Promise<Blob> {
  const slides = parseDeckSlides(deck);
  if (!slides.length) {
    throw new Error('This slide deck does not have any slides to export yet.');
  }
  const pages: Array<{ bytes: Uint8Array; width: number; height: number }> = [];
  for (let i = 0; i < slides.length; i++) {
    const canvas = await renderSlideToCanvas(slides[i], i, slides.length, deck, options);
    const jpegUrl = canvas.toDataURL('image/jpeg', 0.9);
    pages.push({
      bytes: dataUrlToUint8Array(jpegUrl),
      width: canvas.width,
      height: canvas.height
    });
  }
  return buildPdfFromJpegs(pages);
}

function xmlEscape(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexColor6(raw: unknown, fallback = '0F172A'): string {
  const s = String(raw || '').trim();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    if (hex[1].length === 3) {
      return hex[1]
        .split('')
        .map((c) => c + c)
        .join('')
        .toUpperCase();
    }
    return hex[1].toUpperCase();
  }
  return fallback;
}

function pctToEmuX(pct: number): number {
  return Math.round((Math.max(0, Math.min(100, pct)) / 100) * 12192000);
}

function pctToEmuY(pct: number): number {
  return Math.round((Math.max(0, Math.min(100, pct)) / 100) * 6858000);
}

function buildPptxTextShapeXml(
  shapeId: number,
  name: string,
  x: number,
  y: number,
  cx: number,
  cy: number,
  text: string,
  opts: { fontSizePt?: number; colorHex?: string; bgHex?: string; align?: string; bold?: boolean; italic?: boolean }
): string {
  const alignVal = opts.align === 'center' ? 'ctr' : opts.align === 'right' ? 'r' : 'l';
  const sz = Math.max(1000, Math.min(9600, Math.round((opts.fontSizePt || 20) * 100)));
  const color = opts.colorHex || '0F172A';
  const fillXml = opts.bgHex
    ? `<a:solidFill><a:srgbClr val="${opts.bgHex}"/></a:solidFill>`
    : '<a:noFill/>';
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const paragraphsXml = lines
    .map(
      (line) =>
        `<a:p><a:pPr algn="${alignVal}"/><a:r><a:rPr lang="en-US" sz="${sz}" b="${opts.bold ? '1' : '0'}" i="${
          opts.italic ? '1' : '0'
        }" dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Plus Jakarta Sans"/><a:ea typeface="Noto Sans SC"/></a:r><a:t>${xmlEscape(
          line
        )}</a:t></a:r></a:p>`
    )
    .join('');

  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${shapeId}" name="${xmlEscape(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${Math.max(200000, cx)}" cy="${Math.max(160000, cy)}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      ${fillXml}
    </p:spPr>
    <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${paragraphsXml}</p:txBody>
  </p:sp>`;
}

export async function exportDeckToPptxBlob(deck: DeckRecordLike): Promise<Blob> {
  const slides = parseDeckSlides(deck);
  if (!slides.length) {
    throw new Error('This slide deck does not have any slides to export yet.');
  }

  const zip = new JSZip();

  const slideOverrideXml: string[] = [];
  const slideRelEntries: string[] = [];
  const slideIdList: string[] = [];

  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    const slideNum = i + 1;
    const palette = getThemePalette(s.accentTheme);
    const bgHex = hexColor6(s.bgColor && s.bgColor !== 'transparent' ? s.bgColor : palette.bgTop, 'FFFFFF');

    const shapes: string[] = [];
    let spId = 2;
    const elems = Array.isArray(s.elements) ? s.elements : [];

    if (elems.length > 0) {
      for (const el of elems) {
        if (!el || typeof el !== 'object') continue;
        const x = pctToEmuX(Number(el.x) || 0);
        const y = pctToEmuY(Number(el.y) || 0);
        const cx = pctToEmuX(Number(el.w) || 20);
        const cy = pctToEmuY(Number(el.h) || 12);
        const elBg = el.bgColor && el.bgColor !== 'transparent' ? hexColor6(el.bgColor, '') : '';
        const txt = String(el.text || (el.type === 'image' ? '[Slide Visual Asset]' : '')).trim();
        if (!txt && !elBg) continue;
        shapes.push(
          buildPptxTextShapeXml(spId++, `Item ${spId}`, x, y, cx, cy, txt || ' ', {
            fontSizePt: Math.round(((Number(el.fontSize) || 22) * 72) / 96),
            colorHex: hexColor6(el.color || palette.ink, '0F172A'),
            bgHex: elBg,
            align: el.align,
            bold: Boolean(el.bold),
            italic: Boolean(el.italic)
          })
        );
      }
    } else {
      if (s.kicker) {
        shapes.push(
          buildPptxTextShapeXml(spId++, 'Kicker', 720000, 480000, 10752000, 420000, s.kicker, {
            fontSizePt: 16,
            colorHex: hexColor6(palette.accent, '0F766E'),
            bold: true
          })
        );
      }
      if (s.title) {
        shapes.push(
          buildPptxTextShapeXml(spId++, 'Title', 720000, 920000, 10752000, 900000, s.title, {
            fontSizePt: 34,
            colorHex: hexColor6(palette.ink, '0F172A'),
            bold: true
          })
        );
      }
      if (s.chinese) {
        shapes.push(
          buildPptxTextShapeXml(spId++, 'Chinese', 720000, 1900000, 10752000, 1100000, s.chinese, {
            fontSizePt: 46,
            colorHex: hexColor6(palette.chinese, '0F172A'),
            bold: true
          })
        );
      }
      if (s.pinyin || s.meaning) {
        shapes.push(
          buildPptxTextShapeXml(
            spId++,
            'PinyinMeaning',
            720000,
            3050000,
            10752000,
            900000,
            [s.pinyin, s.meaning].filter(Boolean).join('\n'),
            {
              fontSizePt: 20,
              colorHex: hexColor6(palette.muted, '475569')
            }
          )
        );
      }
      if (Array.isArray(s.bullets) && s.bullets.length) {
        shapes.push(
          buildPptxTextShapeXml(
            spId++,
            'Bullets',
            720000,
            4050000,
            10752000,
            2200000,
            s.bullets.map((b) => `• ${b}`).join('\n'),
            {
              fontSizePt: 19,
              colorHex: hexColor6(palette.ink, '0F172A')
            }
          )
        );
      }
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes.join('\n')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

    zip.file(`ppt/slides/slide${slideNum}.xml`, slideXml);

    const noteText = [s.typedNotes, s.speakerNotes, s.note].filter(Boolean).join('\n\n').trim();
    if (noteText) {
      zip.file(
        `ppt/slides/_rels/slide${slideNum}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>
</Relationships>`
      );
      zip.file(
        `ppt/notesSlides/notesSlide${slideNum}.xml`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
      <p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEscape(noteText)}</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`
      );
      zip.file(
        `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`
      );
      slideOverrideXml.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
      );
    } else {
      zip.file(
        `ppt/slides/_rels/slide${slideNum}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`
      );
    }

    slideOverrideXml.push(
      `<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );
    slideRelEntries.push(
      `<Relationship Id="rId${slideNum + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`
    );
    slideIdList.push(`<p:sldId id="${255 + slideNum}" r:id="rId${slideNum + 1}"/>`);
  }

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideOverrideXml.join('\n  ')}
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slideIdList.join('')}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
  );

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId${slides.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${slideRelEntries.join('\n  ')}
</Relationships>`
  );

  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
  );

  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`
  );

  zip.file(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/theme/theme1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="JiedeEdu Theme">
  <a:themeElements>
    <a:clrScheme name="JiedeEdu">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="334155"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="0F766E"/></a:accent1><a:accent2><a:srgbClr val="EA580C"/></a:accent2>
      <a:accent3><a:srgbClr val="0369A1"/></a:accent3><a:accent4><a:srgbClr val="B45309"/></a:accent4>
      <a:accent5><a:srgbClr val="475569"/></a:accent5><a:accent6><a:srgbClr val="059669"/></a:accent6>
      <a:hlink><a:srgbClr val="0F766E"/></a:hlink><a:folHlink><a:srgbClr val="0369A1"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="JiedeEdu"><a:majorFont><a:latin typeface="Plus Jakarta Sans"/></a:majorFont><a:minorFont><a:latin typeface="Plus Jakarta Sans"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="JiedeEdu"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  });
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      // ignore cleanup
    }
  }, 45000);
}

export async function downloadDeckAsPdf(
  deck: DeckRecordLike,
  options?: { includeNotes?: boolean; filename?: string }
): Promise<string> {
  const blob = await exportDeckToPdfBlob(deck, options);
  const fname = safeFilename(options?.filename || deck.title || 'teaching-slides', 'pdf');
  triggerBlobDownload(blob, fname);
  return fname;
}

export async function downloadDeckAsPptx(
  deck: DeckRecordLike,
  options?: { filename?: string }
): Promise<string> {
  const blob = await exportDeckToPptxBlob(deck);
  const fname = safeFilename(options?.filename || deck.title || 'teaching-slides', 'pptx');
  triggerBlobDownload(blob, fname);
  return fname;
}

const LinguaSlideExporter = {
  parseDeckSlides,
  exportDeckToPdfBlob,
  exportDeckToPptxBlob,
  downloadDeckAsPdf,
  downloadDeckAsPptx
};

if (typeof window !== 'undefined') {
  (window as unknown as { LinguaSlideExporter?: typeof LinguaSlideExporter }).LinguaSlideExporter =
    LinguaSlideExporter;
}

export default LinguaSlideExporter;
