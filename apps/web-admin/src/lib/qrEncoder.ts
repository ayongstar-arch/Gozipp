export interface QrMatrixResult {
  size: number;
  modules: boolean[][];
}

// ISO/IEC 18004 Byte-mode QR Code Tables (Versions 1..10, Error Correction Level M)
// [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]
const QR_EC_M_TABLE: Array<[number, number, number, number, number, number]> = [
  [0, 0, 0, 0, 0, 0], // dummy index 0
  [26, 10, 1, 16, 0, 0], // V1  max 14 bytes
  [44, 16, 1, 28, 0, 0], // V2  max 26 bytes
  [70, 26, 1, 44, 0, 0], // V3  max 42 bytes
  [100, 18, 2, 32, 0, 0], // V4  max 62 bytes
  [134, 24, 2, 43, 0, 0], // V5  max 84 bytes
  [172, 16, 4, 27, 0, 0], // V6  max 106 bytes
  [196, 18, 4, 31, 0, 0], // V7  max 122 bytes
  [242, 22, 2, 38, 2, 39], // V8  max 152 bytes
  [292, 22, 3, 36, 2, 37], // V9  max 180 bytes
  [346, 26, 4, 43, 1, 44], // V10 max 213 bytes
];

const ALIGNMENT_CENTERS: number[][] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Precomputed GF(256) log/antilog with primitive polynomial 0x11d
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

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function bchFormatInfo(maskId: number): number {
  // EC Level M = 00 (2 bits) + 3-bit maskId -> 5-bit value
  const data = (0b00 << 3) | (maskId & 0x7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0b10100110111 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function bchVersionInfo(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0b1111100100101 << (i - 12);
  }
  return (version << 12) | rem;
}

function selectVersion(byteLen: number): number {
  for (let v = 1; v < QR_EC_M_TABLE.length; v++) {
    const [, , g1c, g1d, g2c, g2d] = QR_EC_M_TABLE[v];
    const dataBytes = g1c * g1d + g2c * g2d;
    const countBits = v <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const capacityBytes = Math.floor((dataBytes * 8 - headerBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  throw new Error('QR payload exceeds supported Version 10 capacity');
}

function buildCodewords(bytes: Uint8Array, version: number): number[] {
  const [, ecPerBlock, g1c, g1d, g2c, g2d] = QR_EC_M_TABLE[version];
  const totalDataBytes = g1c * g1d + g2c * g2d;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const maxBits = totalDataBytes * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataBytes[i] = b;
  }
  const pads = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < totalDataBytes; i++, p ^= 1) {
    dataBytes[i] = pads[p];
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1c; i++) {
    const blk = dataBytes.slice(offset, offset + g1d);
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
    offset += g1d;
  }
  for (let i = 0; i < g2c; i++) {
    const blk = dataBytes.slice(offset, offset + g2d);
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
    offset += g2d;
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let col = 0; col < maxDataLen; col++) {
    for (const blk of dataBlocks) {
      if (col < blk.length) interleaved.push(blk[col]);
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[col]);
    }
  }
  return interleaved;
}

function createFunctionMatrix(version: number): { size: number; modules: boolean[][]; isFunction: boolean[][] } {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => Array(size).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const dark = dist !== 2 && dist !== 4;
        setFn(top + dy, left + dx, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version] || [];
  for (const r of centers) {
    for (const c of centers) {
      if (isFunction[r][c]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFn(r + dy, c + dx, dist !== 1);
        }
      }
    }
  }

  // Dark module & reserve format info strips
  setFn(size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      isFunction[8][i] = true;
      isFunction[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunction[8][size - 1 - i] = true;
    isFunction[size - 1 - i][8] = true;
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        isFunction[size - 11 + j][i] = true;
        isFunction[i][size - 11 + j] = true;
      }
    }
  }

  return { size, modules, isFunction };
}

function drawFormatAndVersion(modules: boolean[][], size: number, version: number, maskId: number) {
  const fmt = bchFormatInfo(maskId);
  for (let i = 0; i < 15; i++) {
    const bit = Boolean((fmt >> i) & 1);
    if (i < 6) modules[i][8] = bit;
    else if (i < 8) modules[i + 1][8] = bit;
    else modules[size - 15 + i][8] = bit;

    if (i < 8) modules[8][size - 1 - i] = bit;
    else if (i < 9) modules[8][15 - i] = bit;
    else modules[8][14 - i] = bit;
  }
  if (version >= 7) {
    const ver = bchVersionInfo(version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((ver >> i) & 1);
      const a = Math.floor(i / 3);
      const b = i % 3;
      modules[a][size - 11 + b] = bit;
      modules[size - 11 + b][a] = bit;
    }
  }
}

function maskCondition(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(modules: boolean[][], size: number): number {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const b = modules[r][c];
      if (b === modules[r][c + 1] && b === modules[r + 1][c] && b === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  return score;
}

export function generateQrMatrix(text: string): QrMatrixResult {
  const bytes = new TextEncoder().encode(text);
  const version = selectVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const totalBits = codewords.length * 8;

  const { size, modules, isFunction } = createFunctionMatrix(version);

  // Place data bits in upward/downward 2-column zig-zag
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((size - 1 - right) >> 1) % 2 === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunction[r][c]) {
          let bit = false;
          if (bitIdx < totalBits) {
            bit = Boolean((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1);
            bitIdx++;
          }
          modules[r][c] = bit;
        }
      }
    }
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = modules;

  for (let m = 0; m < 8; m++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : val !== maskCondition(m, r, c))),
    );
    drawFormatAndVersion(candidate, size, version, m);
    const s = penaltyScore(candidate, size);
    if (s < bestScore) {
      bestScore = s;
      bestMask = m;
      bestModules = candidate;
    }
  }
  void bestMask;

  return { size, modules: bestModules };
}
