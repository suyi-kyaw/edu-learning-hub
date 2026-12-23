import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import {
  UploadQualityKey,
  getQualityPreset,
  formatBytesCompact,
  fingerprintBytes,
  compressImageBlobIfHelpful,
  runWithConcurrencyPool,
  runUploadWithRetry,
  throwIfAborted,
  isAbortError
} from './media-optimizer';

export interface PptxImportProgress {
  stage: 'reading' | 'parsing' | 'compressing' | 'uploading' | 'finalizing';
  current: number;
  total: number;
  percent?: number;
  bytesOriginal?: number;
  bytesOptimized?: number;
  dedupedCount?: number;
  retrying?: number;
  detail?: string;
}

export interface ImportedPptxDeck {
  title: string;
  templateLevel: string;
  subject: string;
  slides: any[];
  mediaUploaded: number;
  mediaSkipped: number;
  bytesOriginal: number;
  bytesOptimized: number;
  dedupedCount: number;
}

export interface PptxImportOptions {
  uploadMedia: (
    fileOrBlob: Blob,
    filenameHint?: string,
    opts?: { signal?: AbortSignal }
  ) => Promise<{ url: string }>;
  onProgress?: (progress: PptxImportProgress) => void;
  maxSlides?: number;
  quality?: UploadQualityKey;
  signal?: AbortSignal;
  concurrency?: number;
}

const pptXmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  processEntities: false,
  trimValues: false
});

const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_SLIDE_XML_BYTES = 5 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac']);

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac'
};

function asArray<T = any>(val: T | T[] | null | undefined): T[] {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function clampPct(n: unknown, min = 0, max = 100): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Number(Math.min(max, Math.max(min, v)).toFixed(2));
}

function getExtLower(pathStr: string): string {
  const clean = String(pathStr || '').split('?')[0].split('#')[0];
  const idx = clean.lastIndexOf('.');
  if (idx < 0) return '';
  return clean.slice(idx).toLowerCase();
}

function getBaseName(pathStr: string): string {
  const clean = String(pathStr || '').replace(/\\/g, '/');
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

function getDirName(pathStr: string): string {
  const clean = String(pathStr || '').replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '' : clean.slice(0, idx);
}

function normalizePosixPath(raw: string): string {
  const parts = String(raw || '').replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return '';
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

function resolveZipRelTarget(baseFolder: string, target: string): string {
  const raw = String(target || '').trim().replace(/\\/g, '/');
  if (!raw || /^https?:\/\//i.test(raw) || raw.startsWith('data:')) return '';
  const joined = raw.startsWith('/') ? raw.slice(1) : baseFolder ? `${baseFolder}/${raw}` : raw;
  const normalized = normalizePosixPath(joined);
  if (!normalized || normalized.startsWith('..') || normalized.includes('/../')) return '';
  return normalized;
}

function mapPptFontFamily(typeface: string): string {
  const f = String(typeface || '').toLowerCase();
  if (!f) return 'sans';
  if (/kaiti|kai|stkaiti|dfkai|标楷|楷体/.test(f)) return 'kaiti';
  if (/song|simsun|stsong|serif|times|georgia|noto serif|明|宋/.test(f)) return 'serif';
  if (/mono|consolas|courier|menlo|code/.test(f)) return 'mono';
  return 'sans';
}

function extractPptHexColor(fillNode: any): string {
  if (!fillNode || typeof fillNode !== 'object') return '';
  const srgb = fillNode.srgbClr?.['@_val'];
  if (typeof srgb === 'string' && /^[0-9a-fA-F]{6}$/.test(srgb.trim())) {
    return `#${srgb.trim().toLowerCase()}`;
  }
  const schemeVal = String(fillNode.schemeClr?.['@_val'] || '').toLowerCase();
  if (schemeVal === 'bg1' || schemeVal === 'lt1') return '#ffffff';
  if (schemeVal === 'tx1' || schemeVal === 'dk1') return '#0f172a';
  if (schemeVal === 'accent1') return '#0d9488';
  if (schemeVal === 'accent2') return '#dc2626';
  if (schemeVal === 'accent3') return '#2563eb';
  return '';
}

function mapPptShapeKind(prst: string): string {
  const p = String(prst || '').toLowerCase();
  if (p === 'ellipse') return 'circle';
  if (p.includes('roundrect') || p === 'snip2samerect') return 'rounded';
  if (p.includes('arrow')) return 'arrow';
  if (p.includes('callout')) return 'callout';
  if (p === 'line' || p.includes('connector')) return 'line';
  return 'rect';
}

function parsePptTextBody(txBody: any): {
  text: string;
  fontSizePt: number;
  color: string;
  fontFamily: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: string;
} | null {
  if (!txBody || typeof txBody !== 'object') return null;
  const paragraphs = asArray(txBody.p);
  if (!paragraphs.length) return null;

  const lines: string[] = [];
  let firstSizePt = 0;
  let firstColor = '';
  let firstFont = 'sans';
  let isBold = false;
  let isItalic = false;
  let isUnderline = false;
  let align = 'left';

  paragraphs.forEach((p: any, pIdx: number) => {
    if (!p || typeof p !== 'object') return;
    if (pIdx === 0 && p.pPr?.['@_algn']) {
      const algn = String(p.pPr['@_algn']).toLowerCase();
      if (algn === 'ctr') align = 'center';
      else if (algn === 'r') align = 'right';
    }
    const runs = asArray(p.r);
    let lineText = '';
    runs.forEach((r: any) => {
      if (!r || typeof r !== 'object') return;
      const tVal = typeof r.t === 'object' ? (r.t?.['#text'] ?? '') : (r.t ?? '');
      const tStr = String(tVal || '');
      lineText += tStr;
      const rPr = r.rPr;
      if (rPr && typeof rPr === 'object' && tStr.trim()) {
        if (!firstSizePt && rPr['@_sz']) {
          const szVal = Number(rPr['@_sz']);
          if (Number.isFinite(szVal) && szVal > 0) firstSizePt = Math.round(szVal / 100);
        }
        if (!firstColor && rPr.solidFill) {
          firstColor = extractPptHexColor(rPr.solidFill);
        }
        if (firstFont === 'sans') {
          const tf = rPr.ea?.['@_typeface'] || rPr.latin?.['@_typeface'] || '';
          firstFont = mapPptFontFamily(tf);
        }
        if (rPr['@_b'] === '1' || rPr['@_b'] === 1 || rPr['@_b'] === true) isBold = true;
        if (rPr['@_i'] === '1' || rPr['@_i'] === 1 || rPr['@_i'] === true) isItalic = true;
        if (rPr['@_u'] && String(rPr['@_u']).toLowerCase() !== 'none') isUnderline = true;
      }
    });
    if (p.fld && p.fld.t) {
      lineText += String(typeof p.fld.t === 'object' ? p.fld.t['#text'] || '' : p.fld.t);
    }
    lines.push(lineText);
  });

  const text = lines.join('\n').trim();
  if (!text) return null;
  return {
    text,
    fontSizePt: Math.min(84, Math.max(11, firstSizePt || 20)),
    color: firstColor || '#0f172a',
    fontFamily: firstFont,
    bold: isBold,
    italic: isItalic,
    underline: isUnderline,
    align
  };
}

function getZipEntryCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const exact = zip.file(targetPath);
  if (exact) return exact;
  const lower = targetPath.toLowerCase();
  const matchKey = Object.keys(zip.files).find((k) => k.toLowerCase() === lower);
  return matchKey ? zip.files[matchKey] : null;
}

function extractBlipEmbedId(blipFillNode: any): string {
  if (!blipFillNode || typeof blipFillNode !== 'object') return '';
  const blip = blipFillNode.blip;
  if (!blip || typeof blip !== 'object') return '';
  const directEmbed = String(blip['@_embed'] || '').trim();
  if (directEmbed) return directEmbed;
  const exts = asArray(blip.extLst?.ext);
  for (const ext of exts) {
    const svgEmbed = String(ext?.svgBlip?.['@_embed'] || '').trim();
    if (svgEmbed) return svgEmbed;
  }
  return '';
}

async function loadRelsMapForPart(
  zip: JSZip,
  partPath: string
): Promise<Record<string, { type: string; target: string }>> {
  const dir = getDirName(partPath);
  const base = getBaseName(partPath);
  const relsPath = dir ? `${dir}/_rels/${base}.rels` : `_rels/${base}.rels`;
  const relsEntry = getZipEntryCaseInsensitive(zip, relsPath);
  const map: Record<string, { type: string; target: string }> = {};
  if (!relsEntry) return map;
  try {
    const relObj = pptXmlParser.parse(await relsEntry.async('string'));
    asArray(relObj?.Relationships?.Relationship).forEach((rel: any) => {
      if (rel?.['@_Id'] && rel?.['@_Target']) {
        map[String(rel['@_Id'])] = {
          type: String(rel['@_Type'] || ''),
          target: resolveZipRelTarget(dir, String(rel['@_Target']))
        };
      }
    });
  } catch {
    // ignore malformed rels
  }
  return map;
}

function extractBackgroundFromCSld(
  cSld: any,
  relsMap: Record<string, { type: string; target: string }>
): { bgHex: string; bgImageTarget: string } {
  const bgPr = cSld?.bg?.bgPr;
  const bgHex = extractPptHexColor(bgPr?.solidFill);
  const embedId = extractBlipEmbedId(bgPr?.blipFill);
  const bgImageTarget = embedId && relsMap[embedId]?.target ? relsMap[embedId].target : '';
  return { bgHex, bgImageTarget };
}

function sanitizeMediaFilename(zipPath: string, ext: string): string {
  const base = getBaseName(zipPath);
  const stem = base.slice(0, Math.max(0, base.length - ext.length));
  const cleanStem =
    stem
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'ppt-media';
  return `${cleanStem}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}${ext}`;
}

async function importPptxInBrowser(file: File, options: PptxImportOptions): Promise<ImportedPptxDeck> {
  if (!file) {
    throw new Error('Please choose a .pptx file to upload.');
  }
  const origName = String(file.name || 'presentation.pptx').trim();
  const fileExt = getExtLower(origName);
  if (fileExt === '.ppt') {
    throw new Error(
      'Legacy binary .ppt files are not directly editable. Please save as .pptx or export as .pdf in PowerPoint / Keynote / Google Slides and upload again.'
    );
  }
  if (fileExt !== '.pptx') {
    throw new Error('Unsupported file format. Please upload a .pptx or .pdf file.');
  }
  if (typeof options?.uploadMedia !== 'function') {
    throw new Error('Media upload service is unavailable. Please refresh and try again.');
  }

  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const maxSlides = Math.max(1, Math.min(60, Number(options.maxSlides) || 60));
  const preset = getQualityPreset(options.quality);
  const signal = options.signal;
  const concurrency = Math.max(1, Math.min(6, Number(options.concurrency) || 3));

  throwIfAborted(signal);
  onProgress({ stage: 'reading', current: 0, total: 1, percent: 4, detail: 'Reading PowerPoint archive…' });

  let zip: JSZip;
  try {
    const buffer = await file.arrayBuffer();
    zip = await JSZip.loadAsync(buffer);
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('encrypt') || msg.includes('password')) {
      throw new Error('This .pptx file is password-protected. Please remove the password and upload again.');
    }
    throw new Error('Could not open this .pptx file. Ensure it is a valid PowerPoint (.pptx) archive.');
  }

  let slideWidth = 12192000;
  let slideHeight = 6858000;
  const orderedSlidePaths: string[] = [];

  const presEntry = getZipEntryCaseInsensitive(zip, 'ppt/presentation.xml');
  if (presEntry) {
    const presXml = await presEntry.async('string');
    const presObj = pptXmlParser.parse(presXml);
    const sldSz = presObj?.presentation?.sldSz;
    if (sldSz) {
      const cx = Number(sldSz['@_cx']);
      const cy = Number(sldSz['@_cy']);
      if (Number.isFinite(cx) && cx > 0) slideWidth = cx;
      if (Number.isFinite(cy) && cy > 0) slideHeight = cy;
    }

    const presRelsEntry = getZipEntryCaseInsensitive(zip, 'ppt/_rels/presentation.xml.rels');
    const presRelMap: Record<string, string> = {};
    if (presRelsEntry) {
      const relObj = pptXmlParser.parse(await presRelsEntry.async('string'));
      asArray(relObj?.Relationships?.Relationship).forEach((rel: any) => {
        if (rel?.['@_Id'] && rel?.['@_Target']) {
          presRelMap[String(rel['@_Id'])] = resolveZipRelTarget('ppt', String(rel['@_Target']));
        }
      });
    }

    const sldIdRegex = /<(?:\w+:)?sldId\b[^>]*\b(?:r:id|rId)=["']([^"']+)["']/gi;
    let sMatch: RegExpExecArray | null;
    while ((sMatch = sldIdRegex.exec(presXml)) !== null) {
      if (sMatch[1] && presRelMap[sMatch[1]]) {
        orderedSlidePaths.push(presRelMap[sMatch[1]]);
      }
    }
  }

  if (orderedSlidePaths.length === 0) {
    Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number((a.match(/slide(\d+)\.xml/i) || [])[1] || 0);
        const nb = Number((b.match(/slide(\d+)\.xml/i) || [])[1] || 0);
        return na - nb;
      })
      .forEach((p) => orderedSlidePaths.push(p));
  }

  const limitedSlides = orderedSlidePaths.slice(0, maxSlides);
  if (limitedSlides.length === 0) {
    throw new Error('No slides were found inside this .pptx file.');
  }

  const mediaUrlCache = new Map<string, string>();
  const pendingMedia = new Map<string, { zipPath: string; allowedType: 'image' | 'audio'; ext: string }>();

  const queueMedia = (zipPath: string, allowedType: 'image' | 'audio'): string => {
    if (!zipPath) return '';
    const key = `${allowedType}::${zipPath.toLowerCase()}`;
    const ext = getExtLower(zipPath);
    if (allowedType === 'image' && !IMAGE_EXTENSIONS.has(ext)) return '';
    if (allowedType === 'audio' && !AUDIO_EXTENSIONS.has(ext)) return '';
    const entry = getZipEntryCaseInsensitive(zip, zipPath);
    if (!entry) return '';
    if (!pendingMedia.has(key)) {
      pendingMedia.set(key, { zipPath: entry.name, allowedType, ext });
    }
    return key;
  };

  interface DraftSlide {
    id: string;
    layout: string;
    canvasMode: string;
    accentTheme: string;
    backgroundColor: string;
    kicker: string;
    heading: string;
    hanzi: string;
    pinyin: string;
    meaning: string;
    items: any[];
    elements: any[];
    speakerNotes: string;
    inkStrokes: any[];
    typedNotes: any[];
  }

  const importedSlides: DraftSlide[] = [];

  for (let sIdx = 0; sIdx < limitedSlides.length; sIdx++) {
    throwIfAborted(signal);
    onProgress({
      stage: 'parsing',
      current: sIdx + 1,
      total: limitedSlides.length,
      percent: 6 + Math.round(((sIdx + 1) / limitedSlides.length) * 14),
      detail: `Parsing slide ${sIdx + 1} of ${limitedSlides.length}…`
    });

    const slidePath = limitedSlides[sIdx];
    const slideEntry = getZipEntryCaseInsensitive(zip, slidePath);
    if (!slideEntry) continue;
    const slideXml = await slideEntry.async('string');
    if (slideXml.length > MAX_SLIDE_XML_BYTES) continue;
    const slideObj = pptXmlParser.parse(slideXml);
    const sld = slideObj?.sld;
    if (!sld) continue;

    const relsMap = await loadRelsMapForPart(zip, slideEntry.name);

    // Resolve background color & image (slide -> slideLayout -> slideMaster inheritance)
    let { bgHex, bgImageTarget } = extractBackgroundFromCSld(sld?.cSld, relsMap);
    if (!bgHex || !bgImageTarget) {
      const layoutRel = Object.values(relsMap).find((r) => /slideLayout/i.test(r.type) || /slideLayouts\//i.test(r.target));
      if (layoutRel?.target) {
        const layoutEntry = getZipEntryCaseInsensitive(zip, layoutRel.target);
        if (layoutEntry) {
          try {
            const layoutObj = pptXmlParser.parse(await layoutEntry.async('string'));
            const layoutRels = await loadRelsMapForPart(zip, layoutEntry.name);
            const layoutBg = extractBackgroundFromCSld(layoutObj?.sldLayout?.cSld, layoutRels);
            if (!bgHex && layoutBg.bgHex) bgHex = layoutBg.bgHex;
            if (!bgImageTarget && layoutBg.bgImageTarget) bgImageTarget = layoutBg.bgImageTarget;

            if (!bgHex || !bgImageTarget) {
              const masterRel = Object.values(layoutRels).find(
                (r) => /slideMaster/i.test(r.type) || /slideMasters\//i.test(r.target)
              );
              if (masterRel?.target) {
                const masterEntry = getZipEntryCaseInsensitive(zip, masterRel.target);
                if (masterEntry) {
                  const masterObj = pptXmlParser.parse(await masterEntry.async('string'));
                  const masterRels = await loadRelsMapForPart(zip, masterEntry.name);
                  const masterBg = extractBackgroundFromCSld(masterObj?.sldMaster?.cSld, masterRels);
                  if (!bgHex && masterBg.bgHex) bgHex = masterBg.bgHex;
                  if (!bgImageTarget && masterBg.bgImageTarget) bgImageTarget = masterBg.bgImageTarget;
                }
              }
            }
          } catch {
            // ignore layout/master parse failure
          }
        }
      }
    }

    const elements: any[] = [];
    let zCursor = 1;
    let fallbackPlaceholderOffset = 0;

    if (bgImageTarget) {
      const bgMediaKey = queueMedia(bgImageTarget, 'image');
      if (bgMediaKey) {
        elements.push({
          id: `el_bg_${sIdx}`,
          type: 'image',
          xPct: 0,
          yPct: 0,
          wPct: 100,
          hPct: 100,
          zIndex: 0,
          src: '',
          _mediaKey: bgMediaKey,
          alt: `Slide ${sIdx + 1} background`,
          objectFit: 'cover',
          borderRadius: 0,
          opacity: 1
        });
      }
    }

    interface GroupTransform {
      offX: number;
      offY: number;
      chOffX: number;
      chOffY: number;
      scaleX: number;
      scaleY: number;
    }

    const applyGroupTransform = (xfrmNode: any, parentBox: GroupTransform | null) => {
      const rawOffX = Number(xfrmNode?.off?.['@_x'] ?? 0);
      const rawOffY = Number(xfrmNode?.off?.['@_y'] ?? 0);
      const rawExtX = Number(xfrmNode?.ext?.['@_cx'] ?? 0);
      const rawExtY = Number(xfrmNode?.ext?.['@_cy'] ?? 0);
      if (!Number.isFinite(rawExtX) || !Number.isFinite(rawExtY) || rawExtX <= 0 || rawExtY <= 0) return null;

      let absX = rawOffX;
      let absY = rawOffY;
      let absW = rawExtX;
      let absH = rawExtY;
      if (parentBox) {
        absX = parentBox.offX + (rawOffX - parentBox.chOffX) * parentBox.scaleX;
        absY = parentBox.offY + (rawOffY - parentBox.chOffY) * parentBox.scaleY;
        absW = rawExtX * parentBox.scaleX;
        absH = rawExtY * parentBox.scaleY;
      }
      if (!Number.isFinite(absW) || !Number.isFinite(absH) || absW <= 0 || absH <= 0) return null;

      return {
        xPct: clampPct((absX / slideWidth) * 100, 0, 96),
        yPct: clampPct((absY / slideHeight) * 100, 0, 96),
        wPct: clampPct((absW / slideWidth) * 100, 4, 100),
        hPct: clampPct((absH / slideHeight) * 100, 3, 100)
      };
    };

    const walkTree = (treeNode: any, parentBox: GroupTransform | null) => {
      if (!treeNode || typeof treeNode !== 'object') return;

      // 0. AlternateContent wrappers used by modern PowerPoint for graphics/shapes/icons
      for (const ac of asArray(treeNode.AlternateContent)) {
        if (!ac || typeof ac !== 'object') continue;
        const choices = asArray(ac.Choice);
        const beforeCount = elements.length;
        for (const ch of choices) {
          walkTree(ch, parentBox);
        }
        if (elements.length === beforeCount && ac.Fallback) {
          walkTree(ac.Fallback, parentBox);
        }
      }

      // 1. Pictures
      for (const pic of asArray(treeNode.pic)) {
        const embedId = extractBlipEmbedId(pic?.blipFill);
        const relInfo = embedId ? relsMap[embedId] : null;
        if (!relInfo || !relInfo.target) continue;
        const mediaKey = queueMedia(relInfo.target, 'image');
        if (!mediaKey) continue;
        const box = applyGroupTransform(pic?.spPr?.xfrm, parentBox) || { xPct: 12, yPct: 16, wPct: 48, hPct: 54 };
        elements.push({
          id: `el_img_${sIdx}_${zCursor}`,
          type: 'image',
          xPct: box.xPct,
          yPct: box.yPct,
          wPct: box.wPct,
          hPct: box.hPct,
          zIndex: zCursor++,
          src: '',
          _mediaKey: mediaKey,
          alt: String(pic?.nvPicPr?.cNvPr?.['@_descr'] || pic?.nvPicPr?.cNvPr?.['@_name'] || 'Slide image').slice(0, 140),
          objectFit: 'contain',
          borderRadius: 6,
          opacity: 1
        });
      }

      // 2. Text boxes, Shapes & Picture-Filled Shapes
      for (const sp of asArray(treeNode.sp)) {
        const phType = String(sp?.nvSpPr?.nvPr?.ph?.['@_type'] || '').toLowerCase();
        let box = applyGroupTransform(sp?.spPr?.xfrm, parentBox);
        const parsedText = parsePptTextBody(sp?.txBody);
        const shapeBlipEmbedId = extractBlipEmbedId(sp?.spPr?.blipFill);
        const shapeImgRel = shapeBlipEmbedId ? relsMap[shapeBlipEmbedId] : null;

        if (!box && (parsedText || shapeImgRel?.target)) {
          if (phType.includes('title') && !phType.includes('sub')) {
            box = { xPct: 7, yPct: 8, wPct: 86, hPct: 16 };
          } else {
            const topY = Math.min(72, 26 + fallbackPlaceholderOffset * 20);
            fallbackPlaceholderOffset += 1;
            box = { xPct: 7, yPct: topY, wPct: 86, hPct: 24 };
          }
        }
        if (!box) continue;

        const prst = sp?.spPr?.prstGeom?.['@_prst'] || '';
        const shapeKind = mapPptShapeKind(prst);

        // Emit image layer when a shape uses a picture fill (blipFill)
        if (shapeImgRel?.target) {
          const shapeImgKey = queueMedia(shapeImgRel.target, 'image');
          if (shapeImgKey) {
            elements.push({
              id: `el_shpimg_${sIdx}_${zCursor}`,
              type: 'image',
              xPct: box.xPct,
              yPct: box.yPct,
              wPct: box.wPct,
              hPct: box.hPct,
              zIndex: zCursor++,
              src: '',
              _mediaKey: shapeImgKey,
              alt: String(sp?.nvSpPr?.cNvPr?.['@_descr'] || sp?.nvSpPr?.cNvPr?.['@_name'] || 'Shape image').slice(0, 140),
              objectFit: 'cover',
              borderRadius: shapeKind === 'circle' ? 999 : shapeKind === 'rounded' ? 14 : 6,
              opacity: 1
            });
          }
          if (!parsedText) continue;
        }

        const fillColor = extractPptHexColor(sp?.spPr?.solidFill);
        const strokeColor = extractPptHexColor(sp?.spPr?.ln?.solidFill);
        const isGeometryShape = !shapeImgRel?.target && Boolean(fillColor || strokeColor || (prst && shapeKind !== 'rect'));

        if (isGeometryShape) {
          elements.push({
            id: `el_shp_${sIdx}_${zCursor}`,
            type: 'shape',
            shapeKind,
            xPct: box.xPct,
            yPct: box.yPct,
            wPct: box.wPct,
            hPct: shapeKind === 'line' ? Math.max(2, box.hPct) : box.hPct,
            zIndex: zCursor++,
            fillColor: fillColor || (shapeKind === 'line' ? 'transparent' : '#f1f5f9'),
            strokeColor: strokeColor || '#64748b',
            strokeWidth: Math.max(1, Math.min(8, Math.round(Number(sp?.spPr?.ln?.['@_w'] || 12700) / 12700) || 2)),
            text: parsedText ? parsedText.text : '',
            fontFamily: parsedText ? parsedText.fontFamily : 'sans',
            fontSizePt: parsedText ? parsedText.fontSizePt : 18,
            color: parsedText ? parsedText.color : '#0f172a',
            bold: parsedText ? parsedText.bold : false,
            italic: parsedText ? parsedText.italic : false,
            underline: parsedText ? parsedText.underline : false,
            align: parsedText ? parsedText.align : 'center'
          });
        } else if (parsedText) {
          elements.push({
            id: `el_txt_${sIdx}_${zCursor}`,
            type: 'textbox',
            xPct: box.xPct,
            yPct: box.yPct,
            wPct: box.wPct,
            hPct: box.hPct,
            zIndex: zCursor++,
            text: parsedText.text,
            fontFamily: parsedText.fontFamily,
            fontSizePt: phType.includes('title') && parsedText.fontSizePt < 24 ? 32 : parsedText.fontSizePt,
            color: parsedText.color,
            backgroundColor: 'transparent',
            bold: parsedText.bold || phType.includes('title'),
            italic: parsedText.italic,
            underline: parsedText.underline,
            align: parsedText.align
          });
        }
      }

      // 3. Connectors
      for (const cxn of asArray(treeNode.cxnSp)) {
        const box = applyGroupTransform(cxn?.spPr?.xfrm, parentBox);
        if (!box) continue;
        elements.push({
          id: `el_ln_${sIdx}_${zCursor}`,
          type: 'shape',
          shapeKind: 'line',
          xPct: box.xPct,
          yPct: box.yPct,
          wPct: box.wPct,
          hPct: Math.max(2.5, box.hPct),
          zIndex: zCursor++,
          fillColor: 'transparent',
          strokeColor: extractPptHexColor(cxn?.spPr?.ln?.solidFill) || '#334155',
          strokeWidth: 2,
          text: '',
          fontFamily: 'sans',
          fontSizePt: 16,
          color: '#0f172a',
          align: 'center'
        });
      }

      // 4. Nested Groups (with proper affine chOff/chExt -> off/ext scaling)
      for (const grp of asArray(treeNode.grpSp)) {
        const gx = grp?.grpSpPr?.xfrm;
        if (!gx) {
          walkTree(grp, parentBox);
          continue;
        }
        const gOffX = Number(gx.off?.['@_x'] ?? 0);
        const gOffY = Number(gx.off?.['@_y'] ?? 0);
        const gExtX = Number(gx.ext?.['@_cx'] ?? 0);
        const gExtY = Number(gx.ext?.['@_cy'] ?? 0);
        const chOffX = Number(gx.chOff?.['@_x'] ?? gOffX);
        const chOffY = Number(gx.chOff?.['@_y'] ?? gOffY);
        const chExtX = Number(gx.chExt?.['@_cx'] ?? gExtX);
        const chExtY = Number(gx.chExt?.['@_cy'] ?? gExtY);

        const localScaleX = chExtX > 0 && gExtX > 0 ? gExtX / chExtX : 1;
        const localScaleY = chExtY > 0 && gExtY > 0 ? gExtY / chExtY : 1;

        const nextGroup: GroupTransform = parentBox
          ? {
              offX: parentBox.offX + (gOffX - parentBox.chOffX) * parentBox.scaleX,
              offY: parentBox.offY + (gOffY - parentBox.chOffY) * parentBox.scaleY,
              chOffX,
              chOffY,
              scaleX: parentBox.scaleX * localScaleX,
              scaleY: parentBox.scaleY * localScaleY
            }
          : {
              offX: gOffX,
              offY: gOffY,
              chOffX,
              chOffY,
              scaleX: localScaleX,
              scaleY: localScaleY
            };
        walkTree(grp, nextGroup);
      }
    };

    walkTree(sld?.cSld?.spTree, null);

    // Extract speaker notes & linked audio clips
    let speakerNotes = '';
    for (const rel of Object.values(relsMap)) {
      if (!rel || !rel.target) continue;
      if (/notesSlide/i.test(rel.type) || /notesSlides\//i.test(rel.target)) {
        const noteEntry = getZipEntryCaseInsensitive(zip, rel.target);
        if (noteEntry) {
          const noteObj = pptXmlParser.parse(await noteEntry.async('string'));
          const spList = asArray(noteObj?.notes?.cSld?.spTree?.sp);
          for (const nSp of spList) {
            const ph = String(nSp?.nvSpPr?.nvPr?.ph?.['@_type'] || '').toLowerCase();
            if (ph === 'sldimg' || ph === 'sldnum') continue;
            const parsedNote = parsePptTextBody(nSp?.txBody);
            if (parsedNote?.text) {
              speakerNotes += (speakerNotes ? '\n' : '') + parsedNote.text;
            }
          }
        }
      } else if (AUDIO_EXTENSIONS.has(getExtLower(rel.target))) {
        const audioKey = queueMedia(rel.target, 'audio');
        if (audioKey) {
          elements.push({
            id: `el_aud_${sIdx}_${zCursor}`,
            type: 'audio',
            xPct: 6,
            yPct: 82,
            wPct: 44,
            hPct: 12,
            zIndex: zCursor++,
            src: '',
            _mediaKey: audioKey,
            title: getBaseName(rel.target).slice(0, 60)
          });
        }
      }
    }

    const firstTextEl = elements.find((el) => el.type === 'textbox' && el.text);
    importedSlides.push({
      id: `sl_ppt_${Date.now().toString(36)}_${sIdx}`,
      layout: 'blank',
      canvasMode: 'freeform',
      accentTheme: 'warm-paper',
      backgroundColor: bgHex || '#ffffff',
      kicker: `Slide ${String(sIdx + 1).padStart(2, '0')}`,
      heading: firstTextEl ? String(firstTextEl.text).split('\n')[0].slice(0, 100) : `Slide ${sIdx + 1}`,
      hanzi: '',
      pinyin: '',
      meaning: '',
      items: [],
      elements,
      speakerNotes: speakerNotes.slice(0, 900),
      inkStrokes: [],
      typedNotes: []
    });
  }

  if (importedSlides.length === 0) {
    throw new Error('Could not extract readable slides from this .pptx file.');
  }

  // Deduplicate identical bytes across slides, compress raster images to WebP, then upload concurrently
  const mediaEntries = Array.from(pendingMedia.entries());
  let mediaUploaded = 0;
  let mediaSkipped = 0;
  let bytesOriginal = 0;
  let bytesOptimized = 0;
  let dedupedCount = 0;
  let retryingCount = 0;

  interface UploadTask {
    fingerprint: string;
    mediaKeys: string[];
    blob: Blob;
    filename: string;
  }

  const tasksByFingerprint = new Map<string, UploadTask>();
  const totalMediaEntries = mediaEntries.length;

  for (let i = 0; i < totalMediaEntries; i++) {
    throwIfAborted(signal);
    const [mediaKey, info] = mediaEntries[i];
    onProgress({
      stage: 'compressing',
      current: i + 1,
      total: totalMediaEntries,
      percent: 20 + Math.round(((i + 1) / Math.max(1, totalMediaEntries)) * 18),
      bytesOriginal,
      bytesOptimized,
      dedupedCount,
      detail: `Optimizing media ${i + 1} of ${totalMediaEntries} (${preset.label} mode)…`
    });

    const entry = getZipEntryCaseInsensitive(zip, info.zipPath);
    if (!entry) {
      mediaSkipped++;
      continue;
    }
    const bytes = await entry.async('uint8array');
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
      mediaSkipped++;
      continue;
    }

    const fp = `${info.allowedType}::${fingerprintBytes(bytes)}`;
    const existingTask = tasksByFingerprint.get(fp);
    if (existingTask) {
      existingTask.mediaKeys.push(mediaKey);
      dedupedCount++;
      bytesOriginal += bytes.byteLength;
      continue;
    }

    const mimeType = MIME_BY_EXT[info.ext] || (info.allowedType === 'audio' ? 'audio/mpeg' : 'image/png');
    const rawBlob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
    const compressed =
      info.allowedType === 'image'
        ? await compressImageBlobIfHelpful(rawBlob, info.ext, preset)
        : {
            blob: rawBlob,
            ext: info.ext,
            originalBytes: bytes.byteLength,
            optimizedBytes: bytes.byteLength,
            wasCompressed: false
          };

    bytesOriginal += compressed.originalBytes;
    bytesOptimized += compressed.optimizedBytes;
    const filename = sanitizeMediaFilename(info.zipPath, compressed.ext || info.ext);
    tasksByFingerprint.set(fp, {
      fingerprint: fp,
      mediaKeys: [mediaKey],
      blob: compressed.blob,
      filename
    });
  }

  const uploadTasks = Array.from(tasksByFingerprint.values());
  let completedTasks = 0;

  if (uploadTasks.length > 0) {
    await runWithConcurrencyPool(
      uploadTasks,
      concurrency,
      async (task) => {
        throwIfAborted(signal);
        try {
          const uploaded = await runUploadWithRetry(
            () => options.uploadMedia(task.blob, task.filename, { signal }),
            {
              maxRetries: 2,
              baseDelayMs: 850,
              signal,
              onRetry: (attempt, maxRetries) => {
                retryingCount++;
                onProgress({
                  stage: 'uploading',
                  current: completedTasks,
                  total: uploadTasks.length,
                  percent: 38 + Math.round((completedTasks / uploadTasks.length) * 58),
                  bytesOriginal,
                  bytesOptimized,
                  dedupedCount,
                  retrying: retryingCount,
                  detail: `Retrying slow upload (${attempt}/${maxRetries})…`
                });
              }
            }
          );
          if (uploaded?.url) {
            const urlStr = String(uploaded.url);
            task.mediaKeys.forEach((mk) => mediaUrlCache.set(mk, urlStr));
            mediaUploaded += task.mediaKeys.length;
          } else {
            mediaSkipped += task.mediaKeys.length;
          }
        } catch (err) {
          if (isAbortError(err) || signal?.aborted) {
            throw err;
          }
          mediaSkipped += task.mediaKeys.length;
        } finally {
          completedTasks++;
          const savedBytes = Math.max(0, bytesOriginal - bytesOptimized);
          const savedHint = savedBytes > 16 * 1024 ? ` · saved ${formatBytesCompact(savedBytes)}` : '';
          onProgress({
            stage: 'uploading',
            current: completedTasks,
            total: uploadTasks.length,
            percent: 38 + Math.round((completedTasks / uploadTasks.length) * 58),
            bytesOriginal,
            bytesOptimized,
            dedupedCount,
            retrying: retryingCount,
            detail: `Uploading media ${completedTasks} of ${uploadTasks.length}${savedHint}…`
          });
        }
      },
      signal
    );
  }

  throwIfAborted(signal);
  onProgress({
    stage: 'finalizing',
    current: 1,
    total: 1,
    percent: 98,
    bytesOriginal,
    bytesOptimized,
    dedupedCount,
    detail: 'Opening imported deck in Studio…'
  });

  // Attach uploaded URLs and drop any element whose media could not be uploaded
  for (const slide of importedSlides) {
    slide.elements = slide.elements
      .map((el) => {
        if (!el._mediaKey) return el;
        const resolvedUrl = mediaUrlCache.get(el._mediaKey) || '';
        const { _mediaKey, ...rest } = el;
        void _mediaKey;
        if (!resolvedUrl) return null;
        return { ...rest, src: resolvedUrl };
      })
      .filter(Boolean);
  }

  const cleanTitle = origName.replace(/\.pptx$/i, '').trim().slice(0, 140) || 'Imported PowerPoint';
  return {
    title: cleanTitle,
    templateLevel: 'Raw',
    subject: `Imported from ${origName}`,
    slides: importedSlides,
    mediaUploaded,
    mediaSkipped,
    bytesOriginal,
    bytesOptimized,
    dedupedCount
  };
}

if (typeof window !== 'undefined') {
  (window as any).LinguaPptxImporter = {
    importPptxInBrowser,
    runWithConcurrencyPool,
    runUploadWithRetry,
    getQualityPreset,
    formatBytesCompact,
    isAbortError
  };
}

export { importPptxInBrowser };
