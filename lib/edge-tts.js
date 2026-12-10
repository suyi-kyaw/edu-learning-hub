'use strict';

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud';
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const WIN_EPOCH = 11644473600;
const S_TO_NS = 1e9;

const VOICE_MAP = {
  female: 'zh-CN-XiaoxiaoNeural',
  male: 'zh-CN-YunxiNeural',
};
const DEFAULT_VOICE_KEY = 'female';
const DEFAULT_RATE = '-8%';

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;
const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

let clockSkewSeconds = 0;

function rotr32(v, n) {
  return ((v >>> n) | (v << (32 - n))) >>> 0;
}

function rol16(v) {
  return (((v & 0xffff) << 16) | ((v >>> 16) & 0xffff)) >>> 0;
}

function sigma0(v) {
  return (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
}

function sigma1(v) {
  return (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;
}

function bigSigma0(v) {
  return (rotr32(v, 2) ^ rotr32(v, 13) ^ rotr32(v, 22)) >>> 0;
}

function bigSigma1(v) {
  return (rotr32(v, 6) ^ rotr32(v, 11) ^ rotr32(v, 25)) >>> 0;
}

function expandSha256Schedule(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i++) {
    const s1 = sigma1(words[i - 2]);
    const s0 = sigma0(words[i - 15]);
    words[i] = (s1 + words[i - 7] + s0 + words[i - 16]) >>> 0;
  }
}

function sha256Rounds(state, words, firstRound = 0) {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i++) {
    const t1 = (h + bigSigma1(e) + (g ^ (e & (f ^ g))) + constants[i] + words[i]) >>> 0;
    const t2 = (bigSigma0(a) + ((a & b) | (c & (a | b)))) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256Init(dataBytes) {
  const words = new Array(64).fill(0);
  words[14] = ((dataBytes[0] << 16) | (dataBytes[1] << 8) | dataBytes[2]) >>> 0;
  words[15] = ((dataBytes[3] << 24) | (dataBytes[4] << 16) | (dataBytes[5] << 8) | dataBytes[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let val = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      val += i === 16 ? (sigma1(words[i - 2]) ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : sigma1(words[i - 2]);
    }
    if (i - 7 >= 14) {
      val += words[i - 7];
    }
    if (i - 15 >= 14) {
      val += i === 29 ? (sigma0(words[i - 15]) ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : sigma0(words[i - 15]);
    }
    words[i] = val >>> 0;
  }
  words[30] =
    (sigma1(words[28]) +
      words[23] +
      sigma0(words[15]) +
      words[14] +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]) >>>
    0;
  expandSha256Schedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, idx) => (x + working[idx]) >>> 0);
}

function sha256SaltedDigest(dataBytes) {
  if (dataBytes.length < 7) throw new Error('Token salt too short');
  const totalBitLen = BigInt(57 + dataBytes.length) * 8n;
  const tailLen = dataBytes.length - 7;
  const padZeroCount = (55 - (57 + dataBytes.length) % 64 + 64) % 64;
  const padded = new Uint8Array(tailLen + 1 + padZeroCount + 8);
  padded.set(dataBytes.subarray(7), 0);
  padded[tailLen] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, totalBitLen, false);

  let state = sha256Init(dataBytes.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Array(64);
    for (let j = 0; j < 16; j++) {
      words[j] = view.getUint32(offset + j * 4, false);
    }
    expandSha256Schedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + working[idx]) >>> 0);
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, state[i], false);
  return out;
}

function wordsLe4Even(bytes) {
  const padLen = (4 - (bytes.length % 4)) % 4;
  const padded = new Uint8Array(bytes.length + padLen);
  padded.set(bytes, 0);
  const view = new DataView(padded.buffer);
  const words = [];
  for (let i = 0; i < padded.length; i += 4) {
    words.push(view.getUint32(i, true));
  }
  if (words.length % 2 === 1) words.push(0);
  return words;
}

function cs64Digest(dataBytes, digestBytes) {
  const dView = new DataView(digestBytes.buffer, digestBytes.byteOffset, digestBytes.byteLength);
  const keyA = (dView.getUint32(0, true) | 1) >>> 0;
  const keyB = (dView.getUint32(4, true) | 1) >>> 0;
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];
  const terms = [];
  const offsets = [];
  for (let i = 0; i < CS64_COEFFICIENTS.length; i++) {
    const [coeff, off] = CS64_COEFFICIENTS[i];
    terms.push(Math.imul(coeff, factors[i % 2]) >>> 0);
    offsets.push(off >>> 0);
  }
  const withZero = new Uint8Array(dataBytes.length + 1);
  withZero[0] = 0;
  withZero.set(dataBytes, 1);
  const dataWords = wordsLe4Even(withZero);
  for (let i = 0; i < dataWords.length; i++) {
    const w = dataWords[i];
    let term = Math.imul(w, i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(w), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(CS64_ADJUSTMENT0, factors[0])) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function bytesToHexUpper(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return hex;
}

function generateSecMsGecV2(unixSecondsOverride) {
  const nowSec = typeof unixSecondsOverride === 'number'
    ? unixSecondsOverride
    : Date.now() / 1000 + clockSkewSeconds;
  let ticks = nowSec + WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= S_TO_NS / 100;
  const tokenInput = `${Math.round(ticks)}${TRUSTED_CLIENT_TOKEN}`;
  const dataBytes = new TextEncoder().encode(tokenInput);
  const digest = sha256SaltedDigest(dataBytes);
  const [w0, w1] = cs64Digest(dataBytes, digest);
  const cs64Buf = new Uint8Array(8);
  const csView = new DataView(cs64Buf.buffer);
  csView.setUint32(0, w0, true);
  csView.setUint32(4, w1, true);
  return `${bytesToHexUpper(cs64Buf)}-${bytesToHexUpper(digest)}`;
}

function randomHexUpper(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return bytesToHexUpper(bytes);
}

function randomUuidNoDash() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return randomHexUpper(16).toLowerCase();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeVoiceKey(rawVoice, fallback = DEFAULT_VOICE_KEY) {
  const val = String(rawVoice || '').trim().toLowerCase();
  if (val === 'male' || val === 'yunxi' || val === 'zh-cn-yunxineural') return 'male';
  if (val === 'female' || val === 'xiaoxiao' || val === 'zh-cn-xiaoxiaoneural') return 'female';
  return fallback in VOICE_MAP ? fallback : DEFAULT_VOICE_KEY;
}

function normalizeRate(rawRate, fallback = DEFAULT_RATE) {
  const val = String(rawRate || '').trim();
  if (/^[+-]?\d+%$/.test(val)) {
    return val[0] === '+' || val[0] === '-' ? val : `+${val}`;
  }
  return fallback;
}

async function computeTextDigestSha1Hex8(text, voiceKey, rate = DEFAULT_RATE) {
  const input = new TextEncoder().encode(`${voiceKey}:${rate}:${text}`);
  const hashBuf = await crypto.subtle.digest('SHA-1', input);
  const bytes = new Uint8Array(hashBuf);
  let hex = '';
  for (let i = 0; i < 4; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

async function buildDeterministicAudioMeta({ prefix, lessonId, order, text, voice, rate = DEFAULT_RATE }) {
  const cleanText = String(text || '').trim();
  const voiceKey = normalizeVoiceKey(voice, DEFAULT_VOICE_KEY);
  const voiceName = VOICE_MAP[voiceKey];
  const cleanRate = normalizeRate(rate, DEFAULT_RATE);
  const cleanPrefix = String(prefix || 'lesson-pron')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'lesson-pron';
  const lessonSlug =
    String(lessonId || 'item')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item';
  const numOrder = Number(order);
  const orderPart = Number.isFinite(numOrder) && numOrder >= 0 ? String(Math.floor(numOrder)).padStart(2, '0') : '00';
  const digest = await computeTextDigestSha1Hex8(cleanText, voiceKey, cleanRate);
  const filename = `${cleanPrefix}-${lessonSlug}-${orderPart}-${digest}.mp3`;
  return {
    filename,
    repoPath: `assets/audio/${filename}`,
    digest,
    voiceKey,
    voiceName,
    rate: cleanRate,
    text: cleanText,
  };
}

async function syncClockSkewFromBing() {
  try {
    const res = await fetch(`https://${BASE_URL}`, { method: 'GET' });
    const serverDateStr = res.headers.get('date');
    if (serverDateStr) {
      const serverMs = Date.parse(serverDateStr);
      if (Number.isFinite(serverMs)) {
        clockSkewSeconds = serverMs / 1000 - Date.now() / 1000;
      }
    }
  } catch (_) {}
}

async function openEdgeWebSocket(wssUrl, headers) {
  // Cloudflare Workers WebSocket via fetch Upgrade: websocket
  if (typeof WebSocketPair !== 'undefined') {
    const httpsUrl = wssUrl.replace(/^wss:\/\//i, 'https://');
    const resp = await fetch(httpsUrl, {
      headers: {
        ...headers,
        Upgrade: 'websocket',
      },
    });
    const ws = resp && resp.webSocket;
    if (!ws) {
      throw new Error(`Edge TTS handshake failed (${resp ? resp.status : 'no response'})`);
    }
    ws.accept();
    return ws;
  }

  // Node.js 22+ built-in WebSocket with custom headers
  return new WebSocket(wssUrl, { headers });
}

async function synthesizeOnce(text, voiceName, rate, timeoutMs = 15000) {
  const connId = randomUuidNoDash();
  const secMsGec = generateSecMsGecV2();
  const wssUrl = `wss://${BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
  const headers = {
    Pragma: 'no-cache',
    'Cache-Control': 'no-cache',
    Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
    'Accept-Language': 'en-US,en;q=0.9',
    Cookie: `muid=${randomHexUpper(16)};`,
  };

  const ws = await openEdgeWebSocket(wssUrl, headers);
  const chunks = [];
  const decoder = new TextDecoder();

  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch (_) {}
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => finish(new Error('Edge TTS synthesis timed out.')), timeoutMs);

    const sendPayload = () => {
      try {
        const ts = new Date().toUTCString();
        ws.send(
          `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
            JSON.stringify({
              context: {
                synthesis: {
                  audio: {
                    metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                    outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                  },
                },
              },
            })
        );
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voiceName}'><prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
        ws.send(
          `X-RequestId:${connId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`
        );
      } catch (sendErr) {
        finish(sendErr instanceof Error ? sendErr : new Error('Failed sending SSML'));
      }
    };

    const handleMessage = async (rawData) => {
      if (typeof rawData === 'string') {
        if (rawData.includes('Path:turn.end')) {
          finish(null);
        }
        return;
      }
      let bytes;
      if (rawData instanceof ArrayBuffer) {
        bytes = new Uint8Array(rawData);
      } else if (ArrayBuffer.isView(rawData)) {
        bytes = new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength);
      } else if (rawData && typeof rawData.arrayBuffer === 'function') {
        bytes = new Uint8Array(await rawData.arrayBuffer());
      } else {
        return;
      }
      if (bytes.length < 2) return;
      const headerLen = (bytes[0] << 8) | bytes[1];
      if (bytes.length < 2 + headerLen) return;
      const headerStr = decoder.decode(bytes.subarray(2, 2 + headerLen));
      if (headerStr.includes('Path:audio') && bytes.length > 2 + headerLen) {
        chunks.push(bytes.subarray(2 + headerLen));
      }
    };

    if (typeof ws.binaryType === 'string') {
      ws.binaryType = 'arraybuffer';
    }

    if (typeof WebSocketPair !== 'undefined') {
      // Cloudflare Worker WebSocket is already open after accept()
      ws.addEventListener('message', (ev) => {
        void handleMessage(ev.data);
      });
      ws.addEventListener('error', () => finish(new Error('Edge TTS WebSocket error')));
      ws.addEventListener('close', () => {
        if (!settled) finish(chunks.length ? null : new Error('Edge TTS connection closed early'));
      });
      sendPayload();
    } else {
      ws.onopen = sendPayload;
      ws.onmessage = (ev) => {
        void handleMessage(ev.data);
      };
      ws.onerror = (ev) => finish(new Error(ev?.message || 'Edge TTS handshake or network error'));
      ws.onclose = () => {
        if (!settled) finish(chunks.length ? null : new Error('Edge TTS connection closed early'));
      };
    }
  });

  let total = 0;
  for (const c of chunks) total += c.length;
  if (total < 128) {
    throw new Error('Edge TTS returned empty audio stream.');
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

async function synthesizeEdgeTtsMp3(text, voice = DEFAULT_VOICE_KEY, rate = DEFAULT_RATE) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('Cannot synthesize empty text.');
  }
  const voiceKey = normalizeVoiceKey(voice, DEFAULT_VOICE_KEY);
  const voiceName = VOICE_MAP[voiceKey];
  const cleanRate = normalizeRate(rate, DEFAULT_RATE);

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await synthesizeOnce(cleanText, voiceName, cleanRate);
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await syncClockSkewFromBing();
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error('Edge TTS synthesis failed.');
}

module.exports = {
  VOICE_MAP,
  DEFAULT_VOICE_KEY,
  DEFAULT_RATE,
  normalizeVoiceKey,
  normalizeRate,
  generateSecMsGecV2,
  buildDeterministicAudioMeta,
  synthesizeEdgeTtsMp3,
};
