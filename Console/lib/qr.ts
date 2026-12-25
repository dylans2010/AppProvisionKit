/**
 * Minimal QR Code encoder (byte mode, error correction level M, versions 1-15).
 *
 * Runs fully locally in the browser or on the server. No network requests and no
 * external services are used. Supports up to 415 bytes, which covers access
 * codes, provisioning links and short deep-link payloads.
 */

interface VersionSpec {
  eccPerBlock: number;
  group1: number;
  g1Data: number;
  group2: number;
  g2Data: number;
}

const SPECS: Record<number, VersionSpec> = {
  1: { eccPerBlock: 10, group1: 1, g1Data: 16, group2: 0, g2Data: 0 },
  2: { eccPerBlock: 16, group1: 1, g1Data: 28, group2: 0, g2Data: 0 },
  3: { eccPerBlock: 26, group1: 1, g1Data: 44, group2: 0, g2Data: 0 },
  4: { eccPerBlock: 18, group1: 2, g1Data: 32, group2: 0, g2Data: 0 },
  5: { eccPerBlock: 24, group1: 2, g1Data: 43, group2: 0, g2Data: 0 },
  6: { eccPerBlock: 16, group1: 4, g1Data: 27, group2: 0, g2Data: 0 },
  7: { eccPerBlock: 18, group1: 4, g1Data: 31, group2: 0, g2Data: 0 },
  8: { eccPerBlock: 22, group1: 2, g1Data: 38, group2: 2, g2Data: 39 },
  9: { eccPerBlock: 22, group1: 3, g1Data: 36, group2: 2, g2Data: 37 },
  10: { eccPerBlock: 26, group1: 4, g1Data: 43, group2: 1, g2Data: 44 },
  11: { eccPerBlock: 30, group1: 1, g1Data: 50, group2: 4, g2Data: 51 },
  12: { eccPerBlock: 22, group1: 6, g1Data: 36, group2: 2, g2Data: 37 },
  13: { eccPerBlock: 22, group1: 8, g1Data: 37, group2: 1, g2Data: 38 },
  14: { eccPerBlock: 24, group1: 4, g1Data: 40, group2: 5, g2Data: 41 },
  15: { eccPerBlock: 24, group1: 5, g1Data: 41, group2: 5, g2Data: 42 },
};

const ALIGNMENT: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
};

export const MAX_QR_VERSION = 15;
export const MAX_QR_BYTES = 415;

// GF(256) tables with primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function reedSolomonGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function reedSolomonRemainder(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const degree = generator.length - 1;
  const remainder = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    for (let i = 0; i < degree - 1; i += 1) remainder[i] = remainder[i + 1];
    remainder[degree - 1] = 0;
    for (let i = 0; i < degree; i += 1) remainder[i] ^= gfMul(generator[i + 1], factor);
  }
  return remainder;
}

function dataCodewordsFor(version: number): number {
  const spec = SPECS[version];
  return spec.group1 * spec.g1Data + spec.group2 * spec.g2Data;
}

function charCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

function chooseVersion(byteLength: number): number {
  for (let version = 1; version <= MAX_QR_VERSION; version += 1) {
    const capacityBits = dataCodewordsFor(version) * 8;
    const neededBits = 4 + charCountBits(version) + byteLength * 8;
    if (neededBits <= capacityBits) return version;
  }
  throw new Error(`Text is too long for local QR generation (maximum ${MAX_QR_BYTES} bytes).`);
}

/** Encodes text into the final sequence of data + error correction codewords, interleaved per block. */
export function encodeCodewords(text: string): { version: number; codewords: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_QR_BYTES) throw new Error(`Text is too long for local QR generation (maximum ${MAX_QR_BYTES} bytes).`);
  const version = chooseVersion(bytes.length);
  const capacity = dataCodewordsFor(version);
  const bits: number[] = [];
  const pushBits = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  pushBits(0b0100, 4); // byte mode
  pushBits(bytes.length, charCountBits(version));
  for (const byte of bytes) pushBits(byte, 8);
  const capacityBits = capacity * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataBytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    dataBytes.push(value);
  }
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (dataBytes.length < capacity) {
    dataBytes.push(padBytes[padIndex % 2]);
    padIndex += 1;
  }

  const spec = SPECS[version];
  const generator = reedSolomonGenerator(spec.eccPerBlock);
  const blocks: { data: Uint8Array; ecc: Uint8Array }[] = [];
  let offset = 0;
  const pushGroup = (count: number, size: number) => {
    for (let i = 0; i < count; i += 1) {
      const data = Uint8Array.from(dataBytes.slice(offset, offset + size));
      offset += size;
      blocks.push({ data, ecc: reedSolomonRemainder(data, generator) });
    }
  };
  pushGroup(spec.group1, spec.g1Data);
  pushGroup(spec.group2, spec.g2Data);

  const result: number[] = [];
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) {
      if (i < block.data.length) result.push(block.data[i]);
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i += 1) {
    for (const block of blocks) result.push(block.ecc[i]);
  }
  return { version, codewords: Uint8Array.from(result) };
}

function formatBits(mask: number): number {
  // Error correction level M uses the two-bit indicator 00.
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  return (version << 12) | rem;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export function qrMatrix(text: string): QrMatrix {
  const { version, codewords } = encodeCodewords(text);
  const size = version * 4 + 17;
  const base: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFunction = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    base[y][x] = dark;
    reserved[y][x] = true;
  };

  // Finder patterns and separators.
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const dark = inside && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunction(x, y, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(size - 7, 0);
  drawFinder(0, size - 7);

  // Timing patterns.
  for (let i = 8; i < size - 8; i += 1) {
    if (reserved[6][i] && reserved[i][6]) continue;
    setFunction(i, 6, i % 2 === 0);
    setFunction(6, i, i % 2 === 0);
  }

  // Alignment patterns.
  const positions = ALIGNMENT[version];
  for (const cy of positions) {
    for (const cx of positions) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === positions[positions.length - 1]) || (cx === positions[positions.length - 1] && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunction(cx + dx, cy + dy, dist !== 1);
        }
      }
    }
  }

  // Reserve format information areas.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) setFunction(size - 1 - i, 8, false);
  for (let i = 0; i < 7; i += 1) setFunction(8, size - 1 - i, false);
  setFunction(8, size - 8, true); // always-dark module

  // Reserve and draw version information for version 7+.
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, bit);
      setFunction(b, a, bit);
    }
  }

  // Place data bits in zigzag columns, skipping the vertical timing column.
  const dataBits: number[] = [];
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) dataBits.push((byte >>> i) & 1);
  }
  let bitIndex = 0;
  let direction = -1;
  let row = size - 1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (;;) {
      for (let offset = 0; offset < 2; offset += 1) {
        const cc = col - offset;
        if (!reserved[row][cc]) {
          let dark = false;
          if (bitIndex < dataBits.length) {
            dark = dataBits[bitIndex] === 1;
            bitIndex += 1;
          }
          base[row][cc] = dark;
        }
      }
      row += direction;
      if (row < 0 || row >= size) {
        row -= direction;
        direction = -direction;
        break;
      }
    }
  }

  const maskFn = (mask: number, r: number, c: number): boolean => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  const applyFormat = (matrix: boolean[][], mask: number) => {
    const bits = formatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) matrix[i][8] = bit(i);
    matrix[7][8] = bit(6);
    matrix[8][8] = bit(7);
    matrix[8][7] = bit(8);
    for (let i = 9; i < 15; i += 1) matrix[8][14 - i] = bit(i);
    for (let i = 0; i < 8; i += 1) matrix[8][size - 1 - i] = bit(i);
    for (let i = 8; i < 15; i += 1) matrix[size - 15 + i][8] = bit(i);
    matrix[size - 8][8] = true;
  };

  const penalty = (matrix: boolean[][]): number => {
    let score = 0;
    const runRule = (line: boolean[]) => {
      let runColor = line[0];
      let runLength = 1;
      for (let i = 1; i <= line.length; i += 1) {
        const color = i === line.length ? !runColor : line[i];
        if (color === runColor) {
          runLength += 1;
        } else {
          if (runLength >= 5) score += 3 + (runLength - 5);
          runColor = color;
          runLength = 1;
        }
      }
      // Finder-like patterns: 1:1:3:1:1 with four light modules on either side.
      for (let i = 0; i + 11 <= line.length; i += 1) {
        const patternA = line.slice(i, i + 11).map((module, index) => (module === ([1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0][index] === 1)));
        const patternB = line.slice(i, i + 11).map((module, index) => (module === ([0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1][index] === 1)));
        if (patternA.every(Boolean)) score += 40;
        if (patternB.every(Boolean)) score += 40;
      }
    };
    for (let r = 0; r < size; r += 1) runRule(matrix[r]);
    for (let c = 0; c < size; c += 1) runRule(matrix.map((rowModules) => rowModules[c]));
    for (let r = 0; r < size - 1; r += 1) {
      for (let c = 0; c < size - 1; c += 1) {
        const value = matrix[r][c];
        if (value === matrix[r][c + 1] && value === matrix[r + 1][c] && value === matrix[r + 1][c + 1]) score += 3;
      }
    }
    let dark = 0;
    for (const rowModules of matrix) for (const mod of rowModules) if (mod) dark += 1;
    const percent = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(percent - 50) / 5) * 10;
    return score;
  };

  let best: boolean[][] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate: boolean[][] = base.map((rowModules, r) => rowModules.map((module, c) => (reserved[r][c] ? module : module !== maskFn(mask, r, c))));
    applyFormat(candidate, mask);
    const score = penalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return { version, size, modules: best ?? base };
}

/** Returns a single SVG path covering all dark modules, in module units. */
export function qrSvgPath(text: string): { size: number; path: string } {
  return qrPathFromMatrix(qrMatrix(text));
}

export function qrPathFromMatrix(matrix: QrMatrix): { size: number; path: string } {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y += 1) {
    for (let x = 0; x < matrix.size; x += 1) {
      if (matrix.modules[y][x]) parts.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return { size: matrix.size, path: parts.join("") };
}

/** Generates a standalone SVG string for the QR code. Quiet zone of 4 modules is included. */
export function qrSvg(text: string, pixelSize = 200): string {
  const { size, path } = qrSvgPath(text);
  const quiet = 4;
  const view = size + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${view} ${view}" role="img" aria-label="QR code"><rect width="${view}" height="${view}" fill="#ffffff"/><path d="${path}" transform="translate(${quiet} ${quiet})" fill="#000000" shape-rendering="crispEdges"/></svg>`;
}
