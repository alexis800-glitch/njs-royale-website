#!/usr/bin/env node
// Verifies lib/ticketing/qr.ts against independent implementations.
//
// Two checks, and the second is the one that matters:
//
//   1. MATRIX EQUALITY against the `qrcode` package, for payloads where both
//      encoders choose the same encoding mode. Regenerates
//      tests/fixtures/qr-reference.json, which tests/ticketing-qr.test.ts then
//      asserts against with no dependency at test time.
//
//   2. ROUND-TRIP DECODE: our matrix is rasterised and read back by `jsqr`, a
//      separate decoder. This is the check that answers the only question that
//      matters at a gate — does the symbol we print actually decode to the
//      payload we signed? "It renders" is not evidence of that, and a QR
//      encoder can be wrong in ways that still produce a scannable symbol
//      carrying the wrong bytes. That happened during development here: one
//      format-information cell was mapped to the wrong coordinate, every
//      subsequent bit shifted by one, and the symbols still looked correct.
//
// NEITHER PACKAGE IS A DEPENDENCY OF THIS PROJECT, deliberately. Install them
// into a throwaway directory and point NODE_PATH at it:
//
//   DIR=$(mktemp -d)
//   npm --prefix "$DIR" install qrcode@1.5.4 jsqr@1.4.0 --no-audit --no-fund
//   NODE_PATH="$DIR/node_modules" node scripts/verify-qr.mjs
//
// Run it after any change to lib/ticketing/qr.ts.

import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { encodeQr, qrToText } from '../lib/ticketing/qr.ts'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const fixturePath = join(here, '..', 'tests', 'fixtures', 'qr-reference.json')

let qrcode
let jsQR
try {
  qrcode = require('qrcode')
  jsQR = require('jsqr')
  if (jsQR.default) jsQR = jsQR.default
} catch {
  console.error('qrcode and jsqr are required. See the header of this file for how to install them.')
  process.exit(2)
}

/** Payloads where both encoders pick the same mode, so equality is the right test. */
const EQUALITY_CASES = [
  ['NJS1:T-9HK4M2QX:ABCDEFGHJKMNPQRS', 'Q'],
  ['NJS1:T-ZZZZZZZZ:ZZZZZZZZZZZZZZZZ', 'M'],
  ['HELLO WORLD', 'Q'],
  ['A', 'H'],
  ['https://www.njsbeachresort.com/first-look', 'Q'],
  ['A'.repeat(100), 'Q'],
  ['x'.repeat(120), 'L'],
  ['NJS ROYALE BEACH RESORT: TABLE FOR 6 / 19 DEC 2026', 'Q'],
  ['NJS1:T-2222222Z:ABCDEFGHJKMNPQRS', 'Q'],
]

/**
 * Round-trip payloads. Includes the numeric and mixed-script cases that the
 * reference encoder packs more densely than we do: our symbol is a larger
 * version but must still decode to exactly the same string.
 */
const ROUND_TRIP_CASES = [
  ...EQUALITY_CASES,
  ['NJS1:T-00000000:0000000000000000', 'Q'],
  ['0', 'L'],
  ['njs mixed Case 123', 'M'],
  ['1234567890', 'Q'],
  ['NJS1:T-9HK4M2QX:ABCDEFGHJKMNPQRS', 'L'],
  ['NJS1:T-9HK4M2QX:ABCDEFGHJKMNPQRS', 'H'],
]

const SCALE = 6
const QUIET = 4

function rasterise(matrix) {
  const extent = (matrix.size + QUIET * 2) * SCALE
  const pixels = new Uint8ClampedArray(extent * extent * 4)
  for (let y = 0; y < extent; y++) {
    for (let x = 0; x < extent; x++) {
      const row = Math.floor(y / SCALE) - QUIET
      const col = Math.floor(x / SCALE) - QUIET
      const dark =
        row >= 0 && col >= 0 && row < matrix.size && col < matrix.size && matrix.modules[row][col]
      const value = dark ? 0 : 255
      const offset = (y * extent + x) * 4
      pixels[offset] = value
      pixels[offset + 1] = value
      pixels[offset + 2] = value
      pixels[offset + 3] = 255
    }
  }
  return { pixels, extent }
}

let failures = 0

// ── 1. Matrix equality, and fixture regeneration ────────────────────────────
const fixtureCases = []
for (const [text, level] of EQUALITY_CASES) {
  const reference = qrcode.create(text, { errorCorrectionLevel: level })
  const size = reference.modules.size
  const data = reference.modules.data
  const rows = []
  for (let r = 0; r < size; r++) {
    let row = ''
    for (let c = 0; c < size; c++) row += data[r * size + c] ? '#' : '.'
    rows.push(row)
  }
  fixtureCases.push({
    text,
    level,
    version: reference.version,
    mask: reference.maskPattern,
    matrix: rows,
  })

  const mine = encodeQr(text, { level })
  const same = qrToText(mine) === rows.join('\n')
  if (!same) {
    failures++
    console.error(
      `MATRIX MISMATCH  ${level} ${JSON.stringify(text.slice(0, 40))}  ` +
        `mine v${mine.version}/mask${mine.mask} ref v${reference.version}/mask${reference.maskPattern}`,
    )
  } else {
    console.log(`matrix ok    ${level} v${mine.version} mask${mine.mask}  ${JSON.stringify(text.slice(0, 40))}`)
  }
}

writeFileSync(
  fixturePath,
  `${JSON.stringify(
    {
      note:
        'Reference QR matrices captured from the qrcode npm package (v1.5.4), which is NOT a dependency of this project. Regenerate with scripts/verify-qr.mjs. Each matrix row is one row of modules; # is dark.',
      generator: 'qrcode@1.5.4',
      cases: fixtureCases,
    },
    null,
    2,
  )}\n`,
)
console.log(`\nfixture written: ${fixturePath} (${fixtureCases.length} cases)\n`)

// ── 2. Round-trip decode ────────────────────────────────────────────────────
for (const [text, level] of ROUND_TRIP_CASES) {
  const mine = encodeQr(text, { level })
  const { pixels, extent } = rasterise(mine)
  const decoded = jsQR(pixels, extent, extent)
  if (!decoded) {
    failures++
    console.error(`DECODE FAILED    ${level} v${mine.version}  ${JSON.stringify(text.slice(0, 40))}`)
  } else if (decoded.data !== text) {
    failures++
    console.error(
      `DECODE MISMATCH  ${level} v${mine.version}  expected ${JSON.stringify(text)} got ${JSON.stringify(decoded.data)}`,
    )
  } else {
    console.log(`decode ok    ${level} v${mine.version} mask${mine.mask}  ${JSON.stringify(text.slice(0, 40))}`)
  }
}

console.log(
  `\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}` +
    ` — ${EQUALITY_CASES.length} matrix comparisons, ${ROUND_TRIP_CASES.length} round-trip decodes`,
)
process.exit(failures === 0 ? 0 : 1)
