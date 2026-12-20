// Fastest Bulk IBAN Checksum Validator in Node
//
// One pass over the input bytes. Spaces are skipped and a-z is folded to
// A-Z through a 256-entry value table (digits 0-9, letters 10-35, every
// other byte invalid), so no strings are built per line.
//
// Validity (per the brief): after removing spaces and upper-casing, the
// line is 15..34 chars, matches /^[A-Z]{2}\d{2}[A-Z0-9]+$/, and moving
// the first 4 chars to the end and expanding letters to 10-35 gives a
// number that is 1 mod 97. No country/length table is checked.
//
// The rearranged number is body followed by the 6-digit head
// (letter, letter, digit, digit), so
//   mod97 = (bodyMod * (10^6 mod 97) + head) mod 97
//         = (bodyMod * 27 + head) mod 97.
// bodyMod is accumulated in a plain number and reduced mod 97 only once
// it has absorbed 8+ digits (acc stays far below 2^53, so it is exact),
// instead of a BigInt or a modulo per character.

import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';

// Byte -> value: 0-9 digits, 10-35 letters (either case), 254 space,
// 255 anything else (punctuation, bytes of non-ASCII letters, ...).
const VAL = new Uint8Array(256).fill(255);
for (let c = 48; c <= 57; c++) VAL[c] = c - 48; // 0-9
for (let c = 65; c <= 90; c++) VAL[c] = c - 55; // A-Z -> 10-35
for (let c = 97; c <= 122; c++) VAL[c] = c - 87; // a-z -> 10-35
VAL[32] = 254; // space, stripped anywhere
VAL[10] = 253; // LF, end of line

function ioPaths() {
  // Graded runs mount /input and /output; the kit's local process
  // driver passes the same directories as MAKEFUN_INPUT_DIR and
  // MAKEFUN_OUTPUT_DIR instead. Either way there is one .in file.
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  try {
    const names = readdirSync(inDir);
    for (const name of names) {
      if (name.endsWith('.in')) {
        mkdirSync(outDir, { recursive: true });
        return [inDir + '/' + name, outDir + '/' + name.slice(0, -3) + '.out'];
      }
    }
  } catch {
    // No input directory here (local run): fall through to argv paths.
  }
  return [process.argv[2], process.argv[3]];
}

const [inPath, outPath] = ioPaths();
const buf = readFileSync(inPath);
const n = buf.length;

let out = Buffer.allocUnsafe(1 << 20);
let o = 0;

// Per-line state, reset at every LF.
let pos = 0; // non-space characters seen on this line
let cc0 = 88; // 'X'
let cc1 = 88; // 'X'
let ok = 1; // pattern still possible
let head = 0; // numeric value of the first 4 chars (6 digits)
let acc = 0; // body value, reduced mod 97 periodically
let digits = 0; // digits absorbed into acc since the last reduction

// Hot loop: the common byte is alphanumeric (v <= 35) in the body
// (pos >= 4), so those two tests come first; spaces, LF and invalid
// bytes fall through to the slow branches below.
for (let i = 0; i < n; i++) {
  const v = VAL[buf[i]];
  if (v <= 35) {
    if (pos >= 4) {
      if (ok === 1) {
        if (v <= 9) {
          acc = acc * 10 + v;
          digits += 1;
        } else {
          acc = acc * 100 + v;
          digits += 2;
        }
        if (digits >= 8) {
          acc %= 97;
          digits = 0;
        }
      }
    } else if (pos === 0) {
      if (v >= 10) {
        cc0 = v + 55;
        head = v;
      } else {
        ok = 0;
      }
    } else if (pos === 1) {
      if (ok === 1 && v >= 10) {
        cc1 = v + 55;
        head = head * 100 + v;
      } else {
        // Fewer than 2 leading ASCII letters: answer is XX INVALID.
        cc0 = 88;
        cc1 = 88;
        ok = 0;
      }
    } else if (v <= 9) {
      // Check digits (pos 2 and 3) must be digits.
      head = head * 10 + v;
    } else {
      ok = 0;
    }
    pos++;
    if (pos > 34) ok = 0;
  } else if (v === 254) {
    continue; // space, stripped anywhere
  } else if (v === 253) {
    // End of line: emit "CC VALID\n" (9 bytes) or "CC INVALID\n" (11).
    if (o + 11 > out.length) {
      const bigger = Buffer.allocUnsafe(out.length * 2);
      out.copy(bigger, 0, 0, o);
      out = bigger;
    }
    if (pos < 2) { cc0 = 88; cc1 = 88; } // fewer than 2 leading letters
    out[o++] = cc0;
    out[o++] = cc1;
    out[o++] = 32;
    if (ok === 1 && pos >= 15 && pos <= 34 &&
        ((acc % 97) * 27 + head) % 97 === 1) {
      out[o++] = 86; // V
      out[o++] = 65; // A
      out[o++] = 76; // L
      out[o++] = 73; // I
      out[o++] = 68; // D
    } else {
      out[o++] = 73; // I
      out[o++] = 78; // N
      out[o++] = 86; // V
      out[o++] = 65; // A
      out[o++] = 76; // L
      out[o++] = 73; // I
      out[o++] = 68; // D
    }
    out[o++] = 10;
    pos = 0;
    cc0 = 88;
    cc1 = 88;
    ok = 1;
    head = 0;
    acc = 0;
    digits = 0;
  } else {
    // Punctuation or a byte of a non-ASCII letter: pattern fails, but
    // the first two letters (if any) still decide CC vs XX.
    if (pos === 1) { cc0 = 88; cc1 = 88; }
    ok = 0;
    pos++;
  }
}

// A final line without a trailing LF still gets its answer. (Graded
// inputs always end with LF, and that LF starts no further line.)
if (n > 0 && buf[n - 1] !== 10) {
  if (o + 11 > out.length) {
    const bigger = Buffer.allocUnsafe(out.length * 2);
    out.copy(bigger, 0, 0, o);
    out = bigger;
  }
  if (pos < 2) { cc0 = 88; cc1 = 88; }
  out[o++] = cc0;
  out[o++] = cc1;
  out[o++] = 32;
  if (ok === 1 && pos >= 15 && pos <= 34 &&
      ((acc % 97) * 27 + head) % 97 === 1) {
    out[o++] = 86;
    out[o++] = 65;
    out[o++] = 76;
    out[o++] = 73;
    out[o++] = 68;
  } else {
    out[o++] = 73;
    out[o++] = 78;
    out[o++] = 86;
    out[o++] = 65;
    out[o++] = 76;
    out[o++] = 73;
    out[o++] = 68;
  }
  out[o++] = 10;
}

writeFileSync(outPath, out.subarray(0, o));
