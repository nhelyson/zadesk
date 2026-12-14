/**
 * Zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level M) SVG path generator.
 * Supports payloads up to 62 UTF-8 bytes (Versions 1 to 4: 21x21 to 33x33),
 * ideal for Zalisk ticket QR identifiers ("zalisk:ticket:TK-2026-0001").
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

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsComputeEcc(data: number[], eccLen: number): number[] {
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

// Versions 1..4 at ECC Level M (single block for V1..V3, 2 blocks for V4)
const VERSION_SPECS = [
  { version: 1, size: 21, dataBytes: 16, eccPerBlock: 10, blocks: 1, align: [] as number[] },
  { version: 2, size: 25, dataBytes: 28, eccPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataBytes: 44, eccPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataBytes: 64, eccPerBlock: 18, blocks: 2, align: [6, 26] },
];

// Format info bits for ECC Level M (00) + Mask 0 (000) -> 101010000010010 (0x5412)
const FORMAT_M_MASK0 = 0x5412;

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = Array.from(new TextEncoder().encode(text));
  const spec = VERSION_SPECS.find((v) => bytes.length + 2 <= v.dataBytes) || VERSION_SPECS[3];
  const payload = bytes.slice(0, spec.dataBytes - 2);

  // Build bit buffer: Mode 0100 (Byte), 8-bit length, data, terminator, pad
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  const maxBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords: number[] = [];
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

  // Split into blocks & interleave
  const blockSize = Math.floor(spec.dataBytes / spec.blocks);
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataCodewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock));
  }

  const allBits: number[] = [];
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
  const modules: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));

  const setFn = (r: number, c: number, val: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r][c] = val;
    reserved[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (r0: number, c0: number) => {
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

  // Alignment pattern (Versions 2..4)
  if (spec.align.length > 0) {
    const pos = spec.align[spec.align.length - 1];
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFn(pos + dr, pos + dc, dark);
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Dark module
  setFn(n - 8, 8, true);

  // Reserve & write format info (ECC M, Mask 0)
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

  // Place data bits with Mask 0: (r + c) % 2 === 0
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
        const masked = (r + c) % 2 === 0 ? !bit : bit;
        modules[r][c] = masked;
      }
    }
    upward = !upward;
  }

  return modules;
}

export function generateQrSvgPath(text: string): { size: number; path: string } {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }
  return { size: n, path: parts.join('') };
}
