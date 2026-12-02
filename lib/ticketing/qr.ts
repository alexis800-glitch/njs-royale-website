// A QR code encoder.
//
// =========================================================================
// WHY THIS IS HERE RATHER THAN A DEPENDENCY
// =========================================================================
//
// A ticket needs a QR symbol, and this project has kept its dependency list
// deliberately short: next, react, pg, framer-motion, lucide-react and nothing
// else. A QR encoder is a pure function from a string to a bit matrix — no
// network, no filesystem, no platform surface — so it is a poor reason to add a
// package that runs at build time and ships to a gate device.
//
// It is also small enough to be read. What follows implements ISO/IEC 18004 for
// versions 1 to 10, which is far more than a 32-character payload needs, and
// refuses loudly rather than silently truncating if a payload will not fit.
//
// The output is VERIFIED against an independent implementation rather than
// trusted: tests/ticketing-qr.test.ts compares the module matrix for a set of
// payloads against reference matrices captured from the `qrcode` package, and
// scripts/verify-qr.mjs regenerates those references. A QR code that looks
// plausible but does not scan is exactly the failure that would surface at a
// gate at night, so "it renders" is not evidence and is not treated as such.
//
// =========================================================================
// SCOPE
// =========================================================================
//
// Versions 1-10. Error correction level Q (recovers about 25% of the symbol),
// chosen because a ticket gets folded, put in a pocket and read off a phone
// screen with a cracked protector. Alphanumeric and byte modes; alphanumeric is
// used automatically where the payload allows it, which is a third denser.

// ---------------------------------------------------------------------------
// GF(256) arithmetic, for Reed-Solomon
// ---------------------------------------------------------------------------

/** Primitive polynomial x^8 + x^4 + x^3 + x^2 + 1, as QR specifies. */
const GF_PRIMITIVE = 0x11d

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)

;(function buildTables() {
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= GF_PRIMITIVE
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!
})()

function gfMultiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return EXP[(LOG[a]! + LOG[b]!) % 255]!
}

/** The generator polynomial for `degree` error-correction codewords. */
function generatorPolynomial(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j]! ^ poly[j]!) as number
      next[j + 1] = (next[j + 1]! ^ gfMultiply(poly[j]!, EXP[i]!)) as number
    }
    poly = next
  }
  return poly
}

/** Reed-Solomon remainder: the error-correction codewords for one block. */
export function errorCorrection(data: Uint8Array, count: number): Uint8Array {
  const generator = generatorPolynomial(count)
  const remainder = new Uint8Array(count)
  for (let i = 0; i < data.length; i++) {
    const factor = (data[i]! ^ remainder[0]!) as number
    remainder.copyWithin(0, 1)
    remainder[count - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < count; j++) {
        remainder[j] = (remainder[j]! ^ gfMultiply(generator[j + 1]!, factor)) as number
      }
    }
  }
  return remainder
}

// ---------------------------------------------------------------------------
// Version tables
// ---------------------------------------------------------------------------

/** Total codewords (data + error correction) per version, for versions 1-10. */
const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346]

export type EccLevel = 'L' | 'M' | 'Q' | 'H'

/**
 * Error-correction codewords per block, and number of blocks, by version.
 *
 * Only these two numbers are tabulated. The spec also lists how many data
 * codewords each block holds and how blocks split into two groups of different
 * sizes, but those are DERIVABLE, and deriving them removes two columns of
 * hand-copied numbers per row — the likeliest place for a silent error in an
 * encoder like this. See blockSizes().
 */
const ECC_BLOCKS: Record<EccLevel, [number, number][]> = {
  //        v1      v2      v3      v4      v5      v6      v7      v8      v9      v10
  L: [[0, 0], [7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4]],
  M: [[0, 0], [10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]],
  Q: [[0, 0], [13, 1], [22, 1], [18, 2], [26, 2], [18, 4], [24, 4], [18, 6], [22, 6], [20, 8], [24, 8]],
  H: [[0, 0], [17, 1], [28, 1], [22, 2], [16, 4], [22, 4], [28, 4], [26, 5], [26, 6], [24, 8], [28, 8]],
}

export const MAX_VERSION = 10

/**
 * How the data codewords divide into blocks.
 *
 * The spec's two groups are just the integer division: with `total` data
 * codewords over `blocks` blocks, `total % blocks` blocks hold one codeword
 * more than the rest. The short blocks come first, which is the order
 * interleaving expects.
 */
function blockSizes(dataCodewords: number, blocks: number): number[] {
  const base = Math.floor(dataCodewords / blocks)
  const longBlocks = dataCodewords % blocks
  const sizes: number[] = []
  for (let i = 0; i < blocks - longBlocks; i++) sizes.push(base)
  for (let i = 0; i < longBlocks; i++) sizes.push(base + 1)
  return sizes
}

/** Alignment-pattern centre coordinates per version. */
const ALIGNMENT: number[][] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
]

// ---------------------------------------------------------------------------
// Bit buffer
// ---------------------------------------------------------------------------

class BitBuffer {
  private bits: number[] = []

  push(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.bits.push((value >>> i) & 1)
    }
  }

  get length(): number {
    return this.bits.length
  }

  /** Pads to a byte boundary, then alternates 0xEC / 0x11 to the capacity. */
  toCodewords(capacityCodewords: number): Uint8Array {
    const capacityBits = capacityCodewords * 8
    if (this.bits.length > capacityBits) {
      throw new Error('QR payload exceeds the chosen capacity')
    }
    const bits = this.bits.slice()
    // Terminator: up to four zero bits, but never past the capacity.
    for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0)
    while (bits.length % 8 !== 0 && bits.length < capacityBits) bits.push(0)

    const codewords = new Uint8Array(capacityCodewords)
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0
      for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0)
      codewords[i / 8] = byte
    }
    const filled = Math.ceil(bits.length / 8)
    const PAD = [0xec, 0x11]
    for (let i = filled; i < capacityCodewords; i++) {
      codewords[i] = PAD[(i - filled) % 2]!
    }
    return codewords
  }
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

/** The alphanumeric charset, in its encoding order. Index is the symbol's value. */
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'

type Mode = 'alphanumeric' | 'byte'

function chooseMode(text: string): Mode {
  for (let i = 0; i < text.length; i++) {
    if (ALNUM.indexOf(text[i]!) === -1) return 'byte'
  }
  return 'alphanumeric'
}

const MODE_INDICATOR: Record<Mode, number> = { alphanumeric: 0b0010, byte: 0b0100 }

/** Character-count indicator width. Versions 1-9 and 10-26 differ. */
function countBits(mode: Mode, version: number): number {
  if (mode === 'alphanumeric') return version <= 9 ? 9 : 11
  return version <= 9 ? 8 : 16
}

function encodeData(text: string, mode: Mode, version: number): BitBuffer {
  const buffer = new BitBuffer()
  buffer.push(MODE_INDICATOR[mode], 4)
  buffer.push(text.length, countBits(mode, version))

  if (mode === 'alphanumeric') {
    // Pairs pack into 11 bits; a trailing odd character takes 6.
    for (let i = 0; i + 1 < text.length; i += 2) {
      const first = ALNUM.indexOf(text[i]!)
      const second = ALNUM.indexOf(text[i + 1]!)
      buffer.push(first * 45 + second, 11)
    }
    if (text.length % 2 === 1) {
      buffer.push(ALNUM.indexOf(text[text.length - 1]!), 6)
    }
  } else {
    const bytes = Buffer.from(text, 'utf8')
    for (let i = 0; i < bytes.length; i++) buffer.push(bytes[i]!, 8)
  }
  return buffer
}

// ---------------------------------------------------------------------------
// Format and version information
// ---------------------------------------------------------------------------

const ECC_BITS: Record<EccLevel, number> = { L: 0b01, M: 0b00, Q: 0b11, H: 0b10 }

/** BCH(15,5) format information, XORed with the fixed mask the spec gives. */
function formatBits(level: EccLevel, mask: number): number {
  const data = (ECC_BITS[level] << 3) | mask
  let value = data << 10
  for (let i = 4; i >= 0; i--) {
    if (value & (1 << (i + 10))) value ^= 0b10100110111 << i
  }
  return ((data << 10) | value) ^ 0b101010000010010
}

/** BCH(18,6) version information. Only present from version 7. */
function versionBits(version: number): number {
  let value = version << 12
  for (let i = 5; i >= 0; i--) {
    if (value & (1 << (i + 12))) value ^= 0b1111100100101 << i
  }
  return (version << 12) | value
}

// ---------------------------------------------------------------------------
// The matrix
// ---------------------------------------------------------------------------

export interface QrMatrix {
  size: number
  version: number
  level: EccLevel
  mask: number
  /** Row-major. True is a dark module. */
  modules: boolean[][]
}

function emptyGrid(size: number): (boolean | null)[][] {
  const grid: (boolean | null)[][] = []
  for (let r = 0; r < size; r++) {
    const row: (boolean | null)[] = []
    for (let c = 0; c < size; c++) row.push(null)
    grid.push(row)
  }
  return grid
}

function placeFinder(grid: (boolean | null)[][], row: number, col: number): void {
  // A 7x7 finder, plus the one-module light separator around it. Writing the
  // separator here rather than separately is what keeps the data placement from
  // wandering into it: anything non-null is already claimed.
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = row + r
      const cc = col + c
      if (rr < 0 || cc < 0 || rr >= grid.length || cc >= grid.length) continue
      const onRing = r === 0 || r === 6 || c === 0 || c === 6
      const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4
      const outside = r === -1 || r === 7 || c === -1 || c === 7
      grid[rr]![cc] = outside ? false : onRing || inCore
    }
  }
}

function placeAlignment(grid: (boolean | null)[][], version: number): void {
  const centres = ALIGNMENT[version] ?? []
  for (const row of centres) {
    for (const col of centres) {
      // The three finder corners have no alignment pattern over them.
      if (grid[row]![col] !== null) continue
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const ring = Math.max(Math.abs(r), Math.abs(c))
          grid[row + r]![col + c] = ring !== 1
        }
      }
    }
  }
}

function placeTiming(grid: (boolean | null)[][]): void {
  const size = grid.length
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0
    if (grid[6]![i] === null) grid[6]![i] = dark
    if (grid[i]![6] === null) grid[i]![6] = dark
  }
}

/** Format-information module coordinates, both copies, in bit order 14..0. */
function formatPositions(size: number): [number, number][][] {
  const first: [number, number][] = []
  const second: [number, number][] = []
  for (let i = 0; i <= 5; i++) first.push([8, i])
  first.push([8, 7], [8, 8], [7, 8])
  for (let i = 9; i <= 14; i++) first.push([14 - i, 8])

  // The second copy is an L too, mirrored: the seven most significant bits run
  // up column 8 from the bottom edge, then bit 7 sits at (8, size - 8), then the
  // low bits run right along row 8 to the edge.
  //
  // The bit-7 cell is the one worth care. It is (8, size - 8) and NOT
  // (size - 8, 8) — the latter is the always-dark module. Writing the column
  // coordinate pair the wrong way round leaves (8, size - 8) unreserved, data
  // placement then claims it, and every bit after it in the symbol shifts by
  // one. The symbol still looks like a QR code and still scans; it just decodes
  // to the wrong thing. That was a real bug here, caught only by comparing the
  // module matrix against an independent encoder.
  for (let i = 0; i <= 6; i++) second.push([size - 1 - i, 8])
  second.push([8, size - 8])
  for (let i = 8; i <= 14; i++) second.push([8, size - 15 + i])

  return [first, second]
}

function reserveFormatAreas(grid: (boolean | null)[][]): void {
  const size = grid.length
  for (const positions of formatPositions(size)) {
    for (const [r, c] of positions) grid[r]![c] = false
  }
  // The always-dark module beside the lower-left finder.
  grid[size - 8]![8] = true
}

function reserveVersionAreas(grid: (boolean | null)[][], version: number): void {
  if (version < 7) return
  const size = grid.length
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3)
    const b = (i % 3) + size - 11
    grid[a]![b] = false
    grid[b]![a] = false
  }
}

/** The function-pattern map: true where data must not be written. */
export function functionMap(version: number): boolean[][] {
  const size = 4 * version + 17
  const grid = emptyGrid(size)
  placeFinder(grid, 0, 0)
  placeFinder(grid, 0, size - 7)
  placeFinder(grid, size - 7, 0)
  placeAlignment(grid, version)
  placeTiming(grid)
  reserveFormatAreas(grid)
  reserveVersionAreas(grid, version)
  return grid.map((row) => row.map((cell) => cell !== null))
}

/** Function patterns as actual module values, with format areas left light. */
function functionModules(version: number): (boolean | null)[][] {
  const size = 4 * version + 17
  const grid = emptyGrid(size)
  placeFinder(grid, 0, 0)
  placeFinder(grid, 0, size - 7)
  placeFinder(grid, size - 7, 0)
  placeAlignment(grid, version)
  placeTiming(grid)
  reserveFormatAreas(grid)
  reserveVersionAreas(grid, version)
  return grid
}

/**
 * Writes the codeword bits over the matrix in the spec's zigzag.
 *
 * Two-module columns, right to left, alternating upward and downward, skipping
 * the vertical timing pattern at column 6 and every function module.
 */
function placeData(
  grid: (boolean | null)[][],
  reserved: boolean[][],
  codewords: Uint8Array,
): void {
  const size = grid.length
  let bitIndex = 0
  let upward = true

  for (let right = size - 1; right >= 1; right -= 2) {
    // Column 6 is the timing pattern; the pairing shifts left past it.
    const columnRight = right <= 6 ? right - 1 : right
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (const col of [columnRight, columnRight - 1]) {
        if (col < 0) continue
        if (reserved[row]![col]) continue
        const byte = codewords[bitIndex >>> 3]
        // Past the end of the data the remainder bits are light, as the spec says.
        const bit = byte === undefined ? false : ((byte >>> (7 - (bitIndex & 7))) & 1) === 1
        grid[row]![col] = bit
        bitIndex++
      }
    }
    upward = !upward
  }
}

/** The eight mask conditions. True means the module is inverted. */
function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return col % 3 === 0
    case 3: return (row + col) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default: throw new Error(`Unknown mask ${mask}`)
  }
}

/**
 * The four penalty rules, which decide which mask to use.
 *
 * The scoring exists so the symbol does not contain large blank areas or
 * patterns a scanner mistakes for a finder. Getting it wrong produces a code
 * that still decodes but scans less reliably — which is why it is implemented
 * properly rather than defaulting to mask 0.
 */
function penalty(modules: boolean[][]): number {
  const size = modules.length
  let score = 0

  // Rule 1: runs of five or more of the same colour, in rows and in columns.
  for (let i = 0; i < size; i++) {
    for (const horizontal of [true, false]) {
      let runColour = false
      let runLength = 0
      for (let j = 0; j < size; j++) {
        const value = horizontal ? modules[i]![j]! : modules[j]![i]!
        if (value === runColour) {
          runLength++
        } else {
          if (runLength >= 5) score += runLength - 2
          runColour = value
          runLength = 1
        }
      }
      if (runLength >= 5) score += runLength - 2
    }
  }

  // Rule 2: every 2x2 block of one colour.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c]!
      if (v === modules[r]![c + 1]! && v === modules[r + 1]![c]! && v === modules[r + 1]![c + 1]!) {
        score += 3
      }
    }
  }

  // Rule 3: the 1:1:3:1:1 finder-like pattern with four light modules either side.
  const PATTERN = [true, false, true, true, true, false, true]
  const matchesAt = (line: boolean[], at: number): boolean => {
    for (let k = 0; k < 7; k++) if (line[at + k] !== PATTERN[k]) return false
    const beforeClear = at - 4 >= 0 && line.slice(at - 4, at).every((v) => !v)
    const afterClear = at + 11 <= line.length && line.slice(at + 7, at + 11).every((v) => !v)
    return beforeClear || afterClear
  }
  for (let i = 0; i < size; i++) {
    const row = modules[i]!
    const column: boolean[] = []
    for (let j = 0; j < size; j++) column.push(modules[j]![i]!)
    for (let at = 0; at + 7 <= size; at++) {
      if (matchesAt(row, at)) score += 40
      if (matchesAt(column, at)) score += 40
    }
  }

  // Rule 4: deviation from an even balance of dark and light.
  let dark = 0
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (modules[r]![c]) dark++
  const percent = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10

  return score
}

function writeFormatInfo(modules: boolean[][], level: EccLevel, mask: number): void {
  const size = modules.length
  const bits = formatBits(level, mask)
  const [first, second] = formatPositions(size)
  for (let i = 0; i < 15; i++) {
    // Bit 14 first, per the spec's ordering.
    const bit = ((bits >>> (14 - i)) & 1) === 1
    const a = first![i]!
    const b = second![i]!
    modules[a[0]]![a[1]] = bit
    modules[b[0]]![b[1]] = bit
  }
  modules[size - 8]![8] = true
}

function writeVersionInfo(modules: boolean[][], version: number): void {
  if (version < 7) return
  const size = modules.length
  const bits = versionBits(version)
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1
    const a = Math.floor(i / 3)
    const b = (i % 3) + size - 11
    modules[a]![b] = bit
    modules[b]![a] = bit
  }
}

// ---------------------------------------------------------------------------
// The encoder
// ---------------------------------------------------------------------------

/** Data codewords available at a version and level. */
function dataCapacity(version: number, level: EccLevel): number {
  const [eccPerBlock, blocks] = ECC_BLOCKS[level][version]!
  return TOTAL_CODEWORDS[version]! - eccPerBlock * blocks
}

/** The smallest version that holds `text`, or null if none up to MAX_VERSION does. */
function chooseVersion(text: string, mode: Mode, level: EccLevel): number | null {
  for (let version = 1; version <= MAX_VERSION; version++) {
    const bits = 4 + countBits(mode, version) + payloadBits(text, mode)
    if (bits <= dataCapacity(version, level) * 8) return version
  }
  return null
}

function payloadBits(text: string, mode: Mode): number {
  if (mode === 'alphanumeric') {
    return Math.floor(text.length / 2) * 11 + (text.length % 2) * 6
  }
  return Buffer.from(text, 'utf8').length * 8
}

/**
 * Interleaves data and error-correction codewords, as the spec requires.
 *
 * Blocks are read a codeword at a time across all blocks, so that a scratch
 * across the symbol damages a little of every block rather than destroying one
 * of them. The short blocks run out first, which the index check handles.
 */
function interleave(blocks: Uint8Array[], eccBlocks: Uint8Array[]): Uint8Array {
  const out: number[] = []
  const longest = Math.max(...blocks.map((b) => b.length))
  for (let i = 0; i < longest; i++) {
    for (const block of blocks) {
      if (i < block.length) out.push(block[i]!)
    }
  }
  const eccLength = eccBlocks[0]!.length
  for (let i = 0; i < eccLength; i++) {
    for (const block of eccBlocks) out.push(block[i]!)
  }
  return new Uint8Array(out)
}

/**
 * The data codewords for `text`, before error correction and interleaving.
 *
 * Exported so a test can check them against the published worked example in
 * the specification — 'HELLO WORLD' at version 1, level Q — rather than only
 * comparing whole matrices. When an encoder is wrong, knowing whether it went
 * wrong in the bit stream or in the module placement is most of the diagnosis.
 */
export function dataCodewords(
  text: string,
  level: EccLevel = 'Q',
): { version: number; mode: Mode; codewords: Uint8Array } {
  const mode = chooseMode(text)
  const version = chooseVersion(text, mode, level)
  if (version === null) {
    throw new Error(`QR payload does not fit in version ${MAX_VERSION} at level ${level}`)
  }
  return {
    version,
    mode,
    codewords: encodeData(text, mode, version).toCodewords(dataCapacity(version, level)),
  }
}

export interface EncodeOptions {
  level?: EccLevel
  /** Force a mask, for tests. Normally the lowest-penalty mask is chosen. */
  mask?: number
}

/**
 * Encodes `text` into a QR module matrix.
 *
 * Throws rather than truncating if the payload will not fit in version 10 at
 * the chosen level. A silently shortened ticket payload would produce a QR code
 * that scans and then fails verification, which is far harder to diagnose at a
 * gate than a build that refused.
 */
export function encodeQr(text: string, options: EncodeOptions = {}): QrMatrix {
  const level: EccLevel = options.level ?? 'Q'
  const mode = chooseMode(text)
  const version = chooseVersion(text, mode, level)
  if (version === null) {
    throw new Error(
      `QR payload of ${text.length} characters does not fit in version ${MAX_VERSION} at level ${level}`,
    )
  }

  const capacity = dataCapacity(version, level)
  const codewords = encodeData(text, mode, version).toCodewords(capacity)

  const [eccPerBlock, blockCount] = ECC_BLOCKS[level][version]!
  const sizes = blockSizes(capacity, blockCount)
  const blocks: Uint8Array[] = []
  const eccBlocks: Uint8Array[] = []
  let offset = 0
  for (const size of sizes) {
    const block = codewords.subarray(offset, offset + size)
    offset += size
    blocks.push(block)
    eccBlocks.push(errorCorrection(block, eccPerBlock))
  }
  const final = interleave(blocks, eccBlocks)

  const reserved = functionMap(version)
  const base = functionModules(version)
  placeData(base, reserved, final)

  const solid: boolean[][] = base.map((row) => row.map((cell) => cell === true))

  const candidates = options.mask !== undefined ? [options.mask] : [0, 1, 2, 3, 4, 5, 6, 7]
  let best: { mask: number; modules: boolean[][]; score: number } | null = null
  for (const mask of candidates) {
    const masked = solid.map((row) => row.slice())
    for (let r = 0; r < masked.length; r++) {
      for (let c = 0; c < masked.length; c++) {
        if (reserved[r]![c]) continue
        if (maskCondition(mask, r, c)) masked[r]![c] = !masked[r]![c]
      }
    }
    writeFormatInfo(masked, level, mask)
    writeVersionInfo(masked, version)
    const score = penalty(masked)
    if (!best || score < best.score) best = { mask, modules: masked, score }
  }

  const chosen = best!
  return {
    size: chosen.modules.length,
    version,
    level,
    mask: chosen.mask,
    modules: chosen.modules,
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export interface SvgOptions {
  /** The light border, in modules. Four is the specified minimum. */
  quietZone?: number
  /** Rendered edge length in CSS pixels. */
  size?: number
  dark?: string
  light?: string
  /** Accessible name. An empty string marks the image decorative. */
  title?: string
}

/**
 * The matrix as an SVG string.
 *
 * One `<path>` of rectangles rather than one `<rect>` per module: a version 3
 * symbol has 841 modules, and 841 elements is a page the browser struggles to
 * lay out when several tickets are on screen. The path draws in module
 * coordinates with a viewBox doing the scaling, so it stays crisp at any size
 * and prints properly.
 *
 * The quiet zone is not optional decoration. A QR code printed hard against
 * other ink frequently will not scan, which is exactly the sort of thing that
 * is discovered at a gate rather than in review.
 */
export function qrToSvg(matrix: QrMatrix, options: SvgOptions = {}): string {
  const quiet = options.quietZone ?? 4
  const dark = options.dark ?? '#0A1628'
  const light = options.light ?? '#FFFFFF'
  const extent = matrix.size + quiet * 2

  const parts: string[] = []
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r]![c]) parts.push(`M${c + quiet} ${r + quiet}h1v1h-1z`)
    }
  }

  const titled = options.title
  const label = titled === undefined ? 'Ticket QR code' : titled
  const accessible = label
    ? `role="img" aria-label="${escapeAttribute(label)}"`
    : 'role="presentation" aria-hidden="true"'
  const dimension = options.size ? ` width="${options.size}" height="${options.size}"` : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}"${dimension} ${accessible} shape-rendering="crispEdges">`,
    `<rect width="${extent}" height="${extent}" fill="${light}"/>`,
    `<path d="${parts.join('')}" fill="${dark}"/>`,
    `</svg>`,
  ].join('')
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** The matrix as rows of '#' and '.', for tests and for comparing with a reference. */
export function qrToText(matrix: QrMatrix): string {
  return matrix.modules.map((row) => row.map((cell) => (cell ? '#' : '.')).join('')).join('\n')
}
