import zlib from "node:zlib";

/**
 * Zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level M) PNG Buffer generator.
 * Produces crisp Midnight Navy (#0D1B3D) on pure white (#FFFFFF) PNGs for CID embedding
 * in transactional emails (Gmail, Outlook, Apple Mail) and direct PNG endpoints.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsComputeEcc(data, eccLen) {
  let gen = [1];
  for (let i = 0; i < eccLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], root);
    }
    gen = next;
  }
  const rem = new Array(eccLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < eccLen; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

const VERSION_SPECS = [
  { version: 1, size: 21, dataBytes: 16, eccPerBlock: 10, blocks: 1, align: [] },
  { version: 2, size: 25, dataBytes: 28, eccPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataBytes: 44, eccPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataBytes: 64, eccPerBlock: 18, blocks: 2, align: [6, 26] },
];

const FORMAT_M_MASK0 = 0x5412;

export function generateQrMatrix(text) {
  const bytes = Array.from(Buffer.from(String(text || ""), "utf8"));
  const spec = VERSION_SPECS.find((v) => bytes.length + 2 <= v.dataBytes) || VERSION_SPECS[3];
  const payload = bytes.slice(0, spec.dataBytes - 2);

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  const maxBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    dataCodewords.push(v);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCodewords.length < spec.dataBytes) {
    dataCodewords.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  const blockSize = Math.floor(spec.dataBytes / spec.blocks);
  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataCodewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock));
  }

  const allBits = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      const byte = dataBlocks[b][i];
      for (let k = 7; k >= 0; k--) allBits.push((byte >> k) & 1);
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      const byte = eccBlocks[b][i];
      for (let k = 7; k >= 0; k--) allBits.push((byte >> k) & 1);
    }
  }

  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Array(n).fill(false));
  const reserved = Array.from({ length: n }, () => new Array(n).fill(false));

  const setFn = (r, c, val) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r][c] = val;
    reserved[r][c] = true;
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFn(r, c, inBox && (inBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  if (spec.align.length > 0) {
    const pos = spec.align[spec.align.length - 1];
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        setFn(pos + dr, pos + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
  }

  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }
  setFn(n - 8, 8, true);

  for (let i = 0; i <= 5; i++) {
    const bit = ((FORMAT_M_MASK0 >> i) & 1) === 1;
    setFn(8, n - 1 - i, bit);
    setFn(i, 8, bit);
  }
  setFn(7, 8, ((FORMAT_M_MASK0 >> 6) & 1) === 1);
  setFn(8, n - 7, ((FORMAT_M_MASK0 >> 6) & 1) === 1);
  setFn(8, 8, ((FORMAT_M_MASK0 >> 7) & 1) === 1);
  setFn(8, n - 8, ((FORMAT_M_MASK0 >> 7) & 1) === 1);
  setFn(8, 7, ((FORMAT_M_MASK0 >> 8) & 1) === 1);
  setFn(n - 7, 8, ((FORMAT_M_MASK0 >> 8) & 1) === 1);
  for (let i = 9; i <= 14; i++) {
    const bit = ((FORMAT_M_MASK0 >> i) & 1) === 1;
    setFn(8, 14 - i, bit);
    setFn(n - 15 + i, 8, bit);
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      const r = upward ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (reserved[r][c]) continue;
        const bit = bitIdx < allBits.length ? allBits[bitIdx++] === 1 : false;
        modules[r][c] = (r + c) % 2 === 0 ? !bit : bit;
      }
    }
    upward = !upward;
  }

  return modules;
}

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Renders an ISO QR Code to a crisp RGB PNG Buffer.
 * Default foreground: Midnight Navy (#0D1B3D), background: pure white (#FFFFFF).
 */
export function generateQrPngBuffer(
  text,
  { scale = 6, margin = 3, darkRgb = [13, 27, 61], lightRgb = [255, 255, 255] } = {}
) {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const imgSize = (n + margin * 2) * scale;
  const rowBytes = 1 + imgSize * 3; // filter byte + RGB pixels
  const raw = Buffer.alloc(rowBytes * imgSize);

  for (let y = 0; y < imgSize; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // PNG filter type 0 (None)
    const mr = Math.floor(y / scale) - margin;
    for (let x = 0; x < imgSize; x++) {
      const mc = Math.floor(x / scale) - margin;
      const isDark = mr >= 0 && mr < n && mc >= 0 && mc < n && matrix[mr][mc];
      const rgb = isDark ? darkRgb : lightRgb;
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(imgSize, 0);
  ihdr.writeUInt32BE(imgSize, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
