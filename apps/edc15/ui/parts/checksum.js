/* Checksums of a VAG EDC15 flash image (EDC15P/P+, EDC15V/VM, 512 KB). Shared by the page (included
   into its script) and the command line (build/core/checksum.js).

   The arithmetic and the region layouts are ported line by line from VAG Checksum Fix by MTX
   Electronics (github.com/mtx-electronics/vag-checksum-fix: Bosch_VAG_TDI_v41.cpp and
   Bosch_VAG_TDI_v41_2002.cpp):

     Bosch VAG TDI v4.1 Checksum Algorithm, Version 1.1, Copyright 2008-2012 MTX Electronics
     Bosch VAG TDI v4.1 - 2002 Checksum Algorithm, Version 1.0, Copyright 2007-2012 MTX Electronics
     Web: www.mtx-electronics.com

     VAG Checksum Fix is free software: you can redistribute it and/or modify it under the terms of
     the GNU General Public License as published by the Free Software Foundation, either version 3
     of the License, or (at your option) any later version. It is distributed in the hope that it
     will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
     or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

   Only those two layouts. MTX's tool corrects whatever layout the user picks; here a layout is used
   only when every checksum of the file as opened matches it, and no other layout does (TDI v4.1-2002
   only counts with at least one "V4.1" calibration bank: its two code sums alone say nothing about
   the maps). Every edited byte must lie inside a region the layout sums, or nothing is corrected.
   Otherwise nothing is corrected and the file is saved as edited. After correcting, the result is
   checked again, and the only bytes that may differ from the edited file are the checksum values. */
const CHK_SIZE = 0x80000;
const CHK_NAMES = {v41: "TDI v4.1", v41_2002: "TDI v4.1-2002"};
const chkW = (b, a) => b[a] | (b[a + 1] << 8);
const chkRd = (b, a) => (b[a] | (b[a + 1] << 8) | (b[a + 2] << 16) | (b[a + 3] << 24)) >>> 0;
function chkWr(b, a, v) { b[a] = v & 0xff; b[a + 1] = (v >>> 8) & 0xff; b[a + 2] = (v >>> 16) & 0xff; b[a + 3] = (v >>> 24) & 0xff; }

/* ---------- TDI v4.1 (tdi41_checksum_calculate / tdi41_checksum_search) ---------- */
function tdi41Calc(b, p, end, seedA, seedB) {
 let v1, v2;
 do {
  v2 = 0;
  seedA = (seedA ^ chkW(b, p)) & 0xffff;
  p += 2;
  if ((seedB & 0xf) > 0) {
   v1 = seedA >> (16 - (seedB & 0xf));
   seedA = (seedA << (seedB & 0xf)) & 0xffff;
   seedA |= v1;
   v2 = seedA & 1;
  }
  seedB = (seedB - chkW(b, p)) & 0xffff;
  seedB = (seedB - v2) & 0xffff;
  p += 2;
  seedB ^= seedA;
  if (p === end) break;
  seedA = (seedA - chkW(b, p)) & 0xffff;
  p += 2;
  seedA = (seedA + 0xdaac) & 0xffff;
  seedB = (seedB ^ chkW(b, p)) & 0xffff;
  p += 2;
  if ((seedA & 0xf) > 0) {
   v1 = (seedB << (16 - (seedA & 0xf))) & 0xffff;
   seedB >>= (seedA & 0xf);
   seedB |= v1;
  }
 } while (p !== end);
 seedA = (seedA - 0x8631) & 0xffff;
 seedA = (seedA + 0xdaac) & 0xffff;
 seedB ^= 0xdf9b;
 return ((seedB << 16) >>> 0) + seedA;
}
const TDI41_BOUNDS = [0x10000, 0x14000, 0x4c000, 0x50000, 0x50b80, 0x5c000, 0x60000, 0x60b80, 0x6c000, 0x70000, 0x70b80, 0x7c000];
/** Eleven regions: each runs from one boundary to 4 bytes before the next, where its sum is stored.
 *  The search's own seeds stay 0 (the calculation gets copies), so the first region starts from
 *  0, 0 and every later one from 0x8631, 0xEFCD. */
function tdi41Regions() {
 return TDI41_BOUNDS.slice(0, -1).map((s, i) => {
  const e = TDI41_BOUNDS[i + 1] - 4;
  return {start: s, store: e, calc: b => tdi41Calc(b, s, e, i ? 0x8631 : 0, i ? 0xefcd : 0)};
 });
}

/* ---------- TDI v4.1-2002 (tdi41_2002_checksum_calculate / tdi41_2002_checksum_search) ---------- */
function tdi2002Calc(b, start, end, seedA, seedB, seedC, seedD, firstPass) {
 let count = Math.floor(start / 2);
 const endCount = Math.floor(end / 2);
 let addr = start, v1 = 0, v2 = 0, v3, v4, v5, v6, v7 = 0;
 if (count !== endCount) {
  v1 = seedA;
  v2 = seedB;
  if (start === 0x8000) {
   v1 = v1 ^ 0xd565;
   v2 = (v2 + 0x308a) & 0xffff;
  }
  do {
   v1 ^= (b[addr + 1] << 8) + b[addr];
   v3 = v2 & 0xf;
   ++count;
   addr += 2;
   v4 = 0;
   if (v2 & 0xf) {
    do {
     v4 = v1 >> 15;
     v1 = ((v1 * 2) + v4) & 0xffff;
     --v3;
    } while (v3);
   }
   v2 = (v2 - (v4 + (b[addr + 1] << 8) + b[addr])) & 0xffff;
   v2 = v1 ^ v2;
   addr += 2;
   ++count;
   if (count > endCount) break;
   v5 = (b[addr + 1] << 8) + b[addr];
   addr += 4;
   v1 = (v1 + 0xffff - v5 + 0xdaad) & 0xffff;
   v6 = b[addr - 1] << 8;
   v2 ^= (v6 + b[addr - 2]) & 0xffff;
   v4 = v1 & 0xf;
   count += 2;
   if (v1 & 0xf) {
    do {
     v6 = v2;                          // (v6 | 0xffff) & v2, with v2 16-bit
     v6 = (v6 << 15) >>> 0;
     v2 = ((v2 >> 1) + v6) & 0xffff;
     --v4;
    } while (v4);
   }
  } while (count <= endCount);
 }
 if (!start) {
  v1 = (v1 - 0x79cf) & 0xffff;
  v2 = (v2 - 0x1033) & 0xffff;
 }
 if (!firstPass) {
  v5 = seedD;
  v1 = (v1 - seedC) & 0xffff;
  v6 = 0xdaad;                         // (seedC | 0xffff) & 0xdaad
  v1 = (v1 + v6 - 1) & 0xffff;
  v7 &= 0xffff;
  for (count = seedC & 0xf; count; v5 = ((v5 >> 15) + v7) & 0xffff) {
   --count;
   v7 = v5;                            // (v7 | 0xffff) & v5, with v5 16-bit
   v7 = (v7 * 2) >>> 0;
  }
  return (v1 + (((v5 ^ v2) << 16) >>> 0)) >>> 0;
 }
 return (v1 + ((v2 << 16) >>> 0)) >>> 0;
}
const V41 = [0x56, 0x34, 0x2e, 0x31];      // "V4.1"
/** Two code sums, then three for each 64 KB bank from 0x40000 that holds "V4.1" 13 bytes after its
 *  first store address. The seeds come from code areas no region writes into. */
function tdi2002Regions(b) {
 const s1 = tdi2002Calc(b, 0x14000, 0x4bffe, 0x8631, 0xefcd, 0, 0, true), s1l = s1 & 0xffff, s1m = s1 >>> 16;
 const s2 = tdi2002Calc(b, 0, 0x7ffe, 0, 0, 0, 0, true), s2l = s2 & 0xffff, s2m = s2 >>> 16;
 const r = (s, e, store, a, bb, c, d) => ({start: s, store, calc: x => tdi2002Calc(x, s, e, a, bb, c, d, false)});
 const out = [r(0x8000, 0xfffb, 0xfffc, s2l, s2m, 0x4531, 0x3550), r(0x10000, 0x13ffb, 0x13ffc, 0, 0, 0x8631, 0xefcd)];
 for (let st = 0x4fffb; st + 5 < b.length; st += 0x10000) {
  if (!V41.every((c, i) => b[st + 13 + i] === c)) continue;
  out.push(r(st - 0x3ffb, st, st + 1, s1l, s1m, s1l, s1m), r(st + 5, st + 0xb80, st + 0xb81, s1l, s1m, s1l, s1m),
   r(st + 0xb85, st + 0xc000, st + 0xc001, s1l, s1m, s1l, s1m));
 }
 return out;
}

/* ---------- checking and correcting ---------- */
function chkRegions(b, layout) { return layout === "v41" ? tdi41Regions() : tdi2002Regions(b); }
/** Every region of every layout, with the stored and calculated value. Changes nothing. */
function checksumReport(b) {
 if (b.length !== CHK_SIZE) return [];
 return Object.keys(CHK_NAMES).map(layout => {
  const regions = chkRegions(b, layout).map(g => ({start: g.start, store: g.store, stored: chkRd(b, g.store), calc: g.calc(b)}));
  return {layout, name: CHK_NAMES[layout], regions, ok: regions.filter(g => g.stored === g.calc).length,
   banks: layout === "v41_2002" ? (regions.length - 2) / 3 : null};
 });
}
/** The layout every checksum of b matches, when exactly one layout does; else why not. */
function checksumDetect(b) {
 if (b.length !== CHK_SIZE) return {layout: null, why: `Checksums are only corrected in 512 KB EDC15 images; this one is ${b.length.toLocaleString("en")} bytes.`};
 const rep = checksumReport(b), full = rep.filter(r => r.ok === r.regions.length && r.banks !== 0);
 if (full.length === 1) return {layout: full[0].layout, name: full[0].name, count: full[0].regions.length};
 if (full.length > 1) return {layout: null, why: "The checksums of the file as opened match more than one layout, so @@NAME@@ can't tell which one this ECU uses."};
 return {layout: null, why: `The checksums of the file as opened don't all match a layout @@NAME@@ knows (${rep.map(r => r.banks === 0 ? `${r.name}: no "V4.1" bank` : `${r.name}: ${r.ok} of ${r.regions.length}`).join(", ")}). It may be an edited file whose checksums weren't corrected, or software that uses another layout.`};
}
/** Corrects the checksums of `edited` with the layout `orig` (the file as opened) fully matches.
 *  Returns {ok: true, bytes, layout, name, fixed} or {ok: false, why}; `edited` itself is never changed. */
function checksumFix(orig, edited) {
 if (edited.length !== orig.length) return {ok: false, why: "The edited image isn't the same size as the file as opened."};
 const d = checksumDetect(orig);
 if (!d.layout) return {ok: false, why: d.why};
 const regs = chkRegions(edited, d.layout), was = chkRegions(orig, d.layout).map(g => g.store).join();
 if (regs.map(g => g.store).join() !== was) return {ok: false, why: "The edits changed where the checksums sit (the \"V4.1\" bank markers), so they weren't corrected."};
 // Each region sums from its start up to its stored value; an edit anywhere else (boot, code, an
 // area this layout doesn't sum) may be protected by a checksum @@NAME@@ doesn't know.
 const inside = i => regs.some(g => i >= g.start && i < g.store + 4);
 for (let i = 0; i < edited.length; i++) if (edited[i] !== orig[i] && !inside(i))
  return {ok: false, why: `An edit at 0x${i.toString(16).toUpperCase()} is outside the areas the ${d.name} checksums cover, so @@NAME@@ can't tell whether another checksum protects it.`};
 const out = new Uint8Array(edited);
 let fixed = 0;
 for (const g of regs) {
  const v = g.calc(out);
  if (chkRd(out, g.store) !== v) { chkWr(out, g.store, v); fixed++; }
 }
 // The same check again on the result: every region of the layout matches, no other layout fully
 // does, and only the checksum values differ from the edited image.
 const again = checksumDetect(out), stores = new Set(regs.flatMap(g => [0, 1, 2, 3].map(i => g.store + i)));
 if (again.layout !== d.layout) return {ok: false, why: "The corrected image didn't check out again, so it wasn't used."};
 for (let i = 0; i < out.length; i++) if (out[i] !== edited[i] && !stores.has(i)) return {ok: false, why: "Correcting would have changed more than the checksums, so it wasn't used."};
 return {ok: true, bytes: out, layout: d.layout, name: d.name, count: regs.length, fixed};
}
if (typeof module === "object" && module.exports) module.exports = {checksumReport, checksumDetect, checksumFix, CHK_NAMES};
