// Compact pure-TS QR Code generator (Byte mode, ECC Level L, Versions 1..6) for zero-dep pairing SVGs.

const VERSION_SPECS: Array<{ version: number; size: number; dataBytes: number; ecBytes: number; align: number[] }> = [
  { version: 1, size: 21, dataBytes: 19, ecBytes: 7, align: [] },
  { version: 2, size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
  { version: 3, size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
  { version: 4, size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
  { version: 5, size: 37, dataBytes: 108, ecBytes: 26, align: [6, 30] },
  { version: 6, size: 41, dataBytes: 136, ecBytes: 18, align: [6, 34] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    GF_EXP[index] = value;
    GF_LOG[value] = index;
    value <<= 1;
    if (value & 0x100) {
      value ^= 0x11d;
    }
  }
  for (let index = 255; index < 512; index += 1) {
    GF_EXP[index] = GF_EXP[index - 255]!;
  }
})();

function gfMultiply(left: number, right: number): number {
  if (left === 0 || right === 0) {
    return 0;
  }
  return GF_EXP[(GF_LOG[left]! + GF_LOG[right]!) % 255]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let index = 0; index < degree; index += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[index]!;
    for (let coeffIndex = 0; coeffIndex < poly.length; coeffIndex += 1) {
      next[coeffIndex] = (next[coeffIndex] ?? 0) ^ poly[coeffIndex]!;
      next[coeffIndex + 1] = (next[coeffIndex + 1] ?? 0) ^ gfMultiply(poly[coeffIndex]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecLength: number): Uint8Array {
  const generator = rsGeneratorPoly(ecLength);
  const buffer = new Uint8Array(data.length + ecLength);
  buffer.set(data, 0);
  for (let index = 0; index < data.length; index += 1) {
    const factor = buffer[index]!;
    if (factor !== 0) {
      for (let polyIndex = 0; polyIndex < generator.length; polyIndex += 1) {
        buffer[index + polyIndex] = (buffer[index + polyIndex] ?? 0) ^ gfMultiply(generator[polyIndex]!, factor);
      }
    }
  }
  return buffer.subarray(data.length);
}

function encodeBitsToCodewords(text: string, spec: (typeof VERSION_SPECS)[number]): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  const bits: number[] = [];
  const pushBits = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1) {
      bits.push((value >> bit) & 1);
    }
  };
  // Byte mode indicator (0100) + 8-bit char count (versions 1..9)
  pushBits(0b0100, 4);
  pushBits(utf8.length, 8);
  for (const byte of utf8) {
    pushBits(byte, 8);
  }
  const maxBits = spec.dataBytes * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  const codewords = new Uint8Array(spec.dataBytes);
  let byteIndex = 0;
  for (let bitIndex = 0; bitIndex < bits.length && byteIndex < spec.dataBytes; bitIndex += 8) {
    let value = 0;
    for (let offset = 0; offset < 8; offset += 1) {
      value = (value << 1) | (bits[bitIndex + offset] ?? 0);
    }
    codewords[byteIndex] = value;
    byteIndex += 1;
  }
  const padBytes = [0xec, 0x11];
  let padCursor = 0;
  while (byteIndex < spec.dataBytes) {
    codewords[byteIndex] = padBytes[padCursor % 2]!;
    padCursor += 1;
    byteIndex += 1;
  }
  return codewords;
}

function interleaveCodewords(data: Uint8Array, spec: (typeof VERSION_SPECS)[number]): Uint8Array {
  if (spec.version !== 6) {
    const ec = rsEncode(data, spec.ecBytes);
    const combined = new Uint8Array(data.length + ec.length);
    combined.set(data, 0);
    combined.set(ec, data.length);
    return combined;
  }
  // Version 6 Level L has 2 blocks of 68 data + 18 EC bytes
  const block1 = data.subarray(0, 68);
  const block2 = data.subarray(68, 136);
  const ec1 = rsEncode(block1, 18);
  const ec2 = rsEncode(block2, 18);
  const out = new Uint8Array(136 + 36);
  let cursor = 0;
  for (let index = 0; index < 68; index += 1) {
    out[cursor++] = block1[index]!;
    out[cursor++] = block2[index]!;
  }
  for (let index = 0; index < 18; index += 1) {
    out[cursor++] = ec1[index]!;
    out[cursor++] = ec2[index]!;
  }
  return out;
}

function computeFormatBits(maskIndex: number): number {
  // ECC Level L = 01
  const data = (0b01 << 3) | maskIndex;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

export function generateQrMatrix(text: string): boolean[][] {
  const byteLength = new TextEncoder().encode(text).length;
  const spec =
    VERSION_SPECS.find((entry) => byteLength + 2 <= entry.dataBytes) ??
    VERSION_SPECS[VERSION_SPECS.length - 1]!;
  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setModule = (row: number, col: number, dark: boolean, lock = true) => {
    if (row >= 0 && row < size && col >= 0 && col < size) {
      modules[row]![col] = dark;
      if (lock) {
        reserved[row]![col] = true;
      }
    }
  };

  const placeFinder = (top: number, left: number) => {
    for (let rowOffset = -1; rowOffset <= 7; rowOffset += 1) {
      for (let colOffset = -1; colOffset <= 7; colOffset += 1) {
        const isBorder = rowOffset === -1 || rowOffset === 7 || colOffset === -1 || colOffset === 7;
        const isOuter = rowOffset === 0 || rowOffset === 6 || colOffset === 0 || colOffset === 6;
        const isCenter = rowOffset >= 2 && rowOffset <= 4 && colOffset >= 2 && colOffset <= 4;
        setModule(top + rowOffset, left + colOffset, !isBorder && (isOuter || isCenter), true);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (const centerRow of spec.align) {
    for (const centerCol of spec.align) {
      if (reserved[centerRow]![centerCol]) {
        continue;
      }
      for (let rowOffset = -2; rowOffset <= 2; rowOffset += 1) {
        for (let colOffset = -2; colOffset <= 2; colOffset += 1) {
          const dist = Math.max(Math.abs(rowOffset), Math.abs(colOffset));
          setModule(centerRow + rowOffset, centerCol + colOffset, dist !== 1, true);
        }
      }
    }
  }

  for (let index = 8; index < size - 8; index += 1) {
    setModule(6, index, index % 2 === 0, true);
    setModule(index, 6, index % 2 === 0, true);
  }
  setModule(size - 8, 8, true, true);

  // Reserve format info cells
  for (let index = 0; index < 9; index += 1) {
    if (index !== 6) {
      reserved[8]![index] = true;
      reserved[index]![8] = true;
    }
  }
  for (let index = 0; index < 8; index += 1) {
    reserved[8]![size - 1 - index] = true;
    reserved[size - 1 - index]![8] = true;
  }

  const data = encodeBitsToCodewords(text, spec);
  const stream = interleaveCodewords(data, spec);
  const streamBits: number[] = [];
  for (const byte of stream) {
    for (let bit = 7; bit >= 0; bit -= 1) {
      streamBits.push((byte >> bit) & 1);
    }
  }

  let bitCursor = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol -= 1;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (const colOffset of [0, -1]) {
        const col = rightCol + colOffset;
        if (col < 0 || reserved[row]![col]) {
          continue;
        }
        const rawBit = bitCursor < streamBits.length ? streamBits[bitCursor++]! : 0;
        // Mask pattern 0: (row + col) % 2 === 0
        const masked = rawBit ^ ((row + col) % 2 === 0 ? 1 : 0);
        modules[row]![col] = masked === 1;
      }
    }
    upward = !upward;
  }

  const formatBits = computeFormatBits(0);
  for (let index = 0; index < 15; index += 1) {
    const bit = ((formatBits >> index) & 1) === 1;
    if (index < 6) {
      modules[index]![8] = bit;
    } else if (index < 8) {
      modules[index + 1]![8] = bit;
    } else {
      modules[size - 15 + index]![8] = bit;
    }
    if (index < 8) {
      modules[8]![size - index - 1] = bit;
    } else if (index < 9) {
      modules[8]![15 - index] = bit;
    } else {
      modules[8]![14 - index] = bit;
    }
  }

  return modules;
}

export function renderQrSvg(text: string, options?: { size?: number; margin?: number }): string {
  const matrix = generateQrMatrix(text);
  const count = matrix.length;
  const margin = options?.margin ?? 2;
  const viewSize = count + margin * 2;
  const pixelSize = options?.size ?? 168;
  const paths: string[] = [];
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (matrix[row]![col]) {
        paths.push(`M${col + margin},${row + margin}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/><path d="${paths.join("")}" fill="#111114"/></svg>`;
}
