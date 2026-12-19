// EDC15 checksums (ui/parts/checksum.js, ported from MTX Electronics' GPL VAG Checksum Fix): layout
// detection, correction and refusals, the `checksum` command and edits through ops.editFile.
// Every image here is synthetic: pseudo-random bytes, never a real read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const require = createRequire(import.meta.url);
const { checksumReport, checksumDetect, checksumFix } = require("../build/core/checksum.js");
const ops = require("../build/core/ops.js");

const SIZE = 0x80000;
const dir = mkdtempSync(join(tmpdir(), "edc15sum-"));
const CLI = join(import.meta.dirname, "../build/cli/motorlogik-edc15.js");
const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: "utf8" });

/** Bytes from a fixed LCG, so the expected values below can be recomputed elsewhere. */
function noise(seed = 1, size = SIZE) {
  const b = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; b[i] = (x >>> 16) & 0xff; }
  return b;
}
/** noise() with "V4.1" 13 bytes after each bank's first store address, as TDI v4.1-2002 images have. */
function noise2002(seed = 1) {
  const b = noise(seed);
  for (const st of [0x4fffb, 0x5fffb, 0x6fffb]) b.set([0x56, 0x34, 0x2e, 0x31], st + 13);
  return b;
}
const rd = (b, a) => (b[a] | (b[a + 1] << 8) | (b[a + 2] << 16) | (b[a + 3] << 24)) >>> 0;
/** An image whose checksums all match `layout`, made by writing the calculated values in. */
function valid(layout, b) {
  const rep = checksumReport(b).find(r => r.layout === layout);
  const out = b.slice();
  for (const g of rep.regions) out.set([g.calc & 0xff, (g.calc >>> 8) & 0xff, (g.calc >>> 16) & 0xff, g.calc >>> 24], g.store);
  return out;
}
const diffs = (a, b) => [...a.keys()].filter(i => a[i] !== b[i]);

test("the port gives the values of an independent line-by-line transcription of MTX's C++", () => {
  // Computed for noise(1) and noise2002(1) by a separate Python transcription of
  // Bosch_VAG_TDI_v41.cpp and Bosch_VAG_TDI_v41_2002.cpp (not derived from this file).
  const v41 = [0x894013f3, 0x44346139, 0xca02cfa2, 0xeab471a0, 0xbccc493c, 0x71bd1665, 0x706ea564, 0x671e3317, 0x606794e3, 0xab814943, 0x045ac75a];
  const v2002 = [0x4bdf7a65, 0x894013f3, 0x08ab36b8, 0x72c86cdd, 0x053c83a3, 0xb552009c, 0xa884cf2f, 0x1c9a5ede, 0xfd034a9d, 0xb3508865, 0x3640dea7];
  assert.deepEqual(checksumReport(noise()).find(r => r.layout === "v41").regions.map(g => g.calc), v41);
  assert.deepEqual(checksumReport(noise2002()).find(r => r.layout === "v41_2002").regions.map(g => g.calc), v2002);
  // MTX's two files sum 0x10000-0x13FFB the same way: the 2002 code's second sum equals v4.1's first.
  assert.equal(v2002[1], v41[0]);
});

test("the regions are MTX's: eleven fixed for TDI v4.1, two plus three per V4.1 bank for 2002", () => {
  const r41 = checksumReport(noise()).find(r => r.layout === "v41").regions;
  assert.deepEqual(r41.map(g => g.store), [0x13ffc, 0x4bffc, 0x4fffc, 0x50b7c, 0x5bffc, 0x5fffc, 0x60b7c, 0x6bffc, 0x6fffc, 0x70b7c, 0x7bffc]);
  const r02 = checksumReport(noise2002()).find(r => r.layout === "v41_2002").regions;
  assert.deepEqual(r02.map(g => g.store), [0xfffc, 0x13ffc, 0x4fffc, 0x50b7c, 0x5bffc, 0x5fffc, 0x60b7c, 0x6bffc, 0x6fffc, 0x70b7c, 0x7bffc]);
  assert.equal(checksumReport(noise()).find(r => r.layout === "v41_2002").regions.length, 2, "no V4.1 marker, no bank sums");
});

test("the layout is the one every checksum matches, and only that one", () => {
  const a = valid("v41", noise(7)), b = valid("v41_2002", noise2002(9));
  assert.deepEqual(checksumDetect(a), { layout: "v41", name: "TDI v4.1", count: 11 });
  assert.deepEqual(checksumDetect(b), { layout: "v41_2002", name: "TDI v4.1-2002", count: 11 });
  const none = checksumDetect(noise(3));
  assert.equal(none.layout, null);
  assert.match(none.why, /don't all match a layout/);
  assert.match(none.why, /TDI v4\.1: 0 of 11/);
  // One region wrong is enough to refuse.
  const one = a.slice(); one[0x30000] ^= 1;
  assert.equal(checksumDetect(one).layout, null);
  assert.match(checksumDetect(one).why, /TDI v4\.1: 10 of 11/);
});

test("TDI v4.1-2002 needs a V4.1 bank: its two code sums alone don't make a match", () => {
  // A TDI v4.1 image whose 0xFFFC also holds the 2002 code sum: still TDI v4.1, not ambiguous.
  const a = valid("v41", noise(13)), c = checksumReport(a).find(r => r.layout === "v41_2002");
  assert.equal(c.regions.length, 2);
  const g = c.regions[0];
  a.set([g.calc & 0xff, (g.calc >>> 8) & 0xff, (g.calc >>> 16) & 0xff, g.calc >>> 24], g.store);
  assert.equal(checksumReport(a).find(r => r.layout === "v41_2002").ok, 2);
  assert.equal(checksumDetect(a).layout, "v41");
  // The same code sums with no TDI v4.1 match either: refused, and the reason names the missing bank.
  const n = valid("v41_2002", noise(14));
  const d = checksumDetect(n);
  assert.equal(d.layout, null);
  assert.match(d.why, /TDI v4\.1-2002: no "V4\.1" bank/);
});

test("an edit outside the regions the layout sums is refused", () => {
  for (const [layout, base, at] of [["v41", valid("v41", noise(15)), 0x5000], ["v41", valid("v41", noise(15)), 0x7c010],
    ["v41_2002", valid("v41_2002", noise2002(16)), 0x20000], ["v41_2002", valid("v41_2002", noise2002(16)), 0x7c010]]) {
    const e = base.slice(); e[at] ^= 1;
    const r = checksumFix(base, e);
    assert.equal(r.ok, false, `${layout} ${at.toString(16)}`);
    assert.match(r.why, new RegExp(`edit at 0x${at.toString(16).toUpperCase()} is outside`));
  }
});

test("only 512 KB images", () => {
  for (const n of [0x40000, 0x100000]) {
    const b = new Uint8Array(n);
    assert.equal(checksumDetect(b).layout, null);
    assert.match(checksumDetect(b).why, /only corrected in 512 KB/);
    assert.equal(checksumFix(b, b).ok, false);
    assert.deepEqual(checksumReport(b), []);
  }
  assert.equal(checksumFix(valid("v41", noise()), new Uint8Array(0x40000)).ok, false);
});

test("correcting changes only the checksum values, checks out again and leaves its inputs alone", () => {
  for (const [layout, base] of [["v41", valid("v41", noise(11))], ["v41_2002", valid("v41_2002", noise2002(12))]]) {
    const orig = base.slice(), edited = base.slice();
    edited[0x52000] ^= 0x10; edited[0x62345] ^= 0x01; edited[0x71000] ^= 0xff;   // "map" edits in three banks
    const before = edited.slice();
    const r = checksumFix(orig, edited);
    assert.equal(r.ok, true, r.why);
    assert.equal(r.layout, layout);
    assert.equal(r.fixed, 3);
    assert.deepEqual(edited, before, "the edited image is not changed");
    assert.deepEqual(orig, base, "the file as opened is not changed");
    const stores = new Set(checksumReport(orig).find(x => x.layout === layout).regions.flatMap(g => [0, 1, 2, 3].map(i => g.store + i)));
    const d = diffs(edited, r.bytes);
    assert.ok(d.length > 0 && d.every(i => stores.has(i)), "only checksum bytes differ");
    assert.equal(checksumDetect(r.bytes).layout, layout);
    // Correcting again changes nothing; an unedited image needs no correction.
    const again = checksumFix(orig, r.bytes);
    assert.equal(again.fixed, 0);
    assert.deepEqual(again.bytes, r.bytes);
    assert.equal(checksumFix(orig, orig).fixed, 0);
  }
});

test("a checksum region edit in any region is caught and corrected", () => {
  const base = valid("v41", noise(21));
  for (const g of checksumReport(base).find(r => r.layout === "v41").regions) {
    const e = base.slice(); e[g.start + 0x100] ^= 0x5a;
    assert.equal(checksumDetect(e).layout, null);
    const r = checksumFix(base, e);
    assert.equal(r.ok, true);
    assert.equal(r.fixed, 1);
    assert.equal(rd(r.bytes, g.store), checksumReport(r.bytes).find(x => x.layout === "v41").regions.find(x => x.store === g.store).calc);
  }
});

test("refuses when the file as opened doesn't check out, or the edits move the checksums", () => {
  const bad = noise(5), e = bad.slice(); e[0x52000] ^= 1;
  const r = checksumFix(bad, e);
  assert.equal(r.ok, false);
  assert.match(r.why, /file as opened don't all match/);
  const b = valid("v41_2002", noise2002(6)), moved = b.slice();
  moved[0x6fffb + 13] = 0x30;                                   // a bank's "V4.1" marker edited away
  const m = checksumFix(b, moved);
  assert.equal(m.ok, false);
  assert.match(m.why, /changed where the checksums sit/);
  assert.equal(checksumFix(b, b.subarray(0, 0x40000)).ok, false);
});

test("motorlogik-edc15 checksum reports the layout and each region, and exits 1 when nothing matches", () => {
  const good = join(dir, "good.bin"), bad = join(dir, "bad.bin");
  writeFileSync(good, valid("v41", noise(31)));
  writeFileSync(bad, noise(32));
  let r = run("checksum", good);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /every checksum matches the TDI v4\.1 layout/);
  assert.match(r.stdout, /TDI v4\.1: 11 of 11 match/);
  r = run("checksum", bad);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /don't all match a layout/);
  const j = JSON.parse(run("checksum", good, "--json").stdout);
  assert.equal(j.ok, true);
  assert.equal(j.layout, "TDI v4.1");
  assert.equal(j.layouts[0].regions.length, 11);
});

const { toolPath } = require("../build/core/tools.js");
const haveXdfkit = (() => { try { return existsSync(toolPath()); } catch { return false; } })();
const needsXdfkit = haveXdfkit ? {} : { skip: "xdfkit isn't in resources/tools (run pnpm tools)" };
/** The cli tests' 4 x 3 test map (16-bit LE, axes then values) at `at`, as a TunerPro XDF. */
const xdf = at => {
  const h = n => "0x" + n.toString(16);
  const ax = (id, a, n) => `<XDFAXIS id="${id}" uniqueid="0x0"><EMBEDDEDDATA mmedaddress="${h(a)}" mmedelementsizebits="16" mmedmajorstridebits="0" mmedminorstridebits="0" mmedtypeflags="0x02" />
      <units>x</units><indexcount>${n}</indexcount><embedinfo type="1" /><datatype>0</datatype><unittype>0</unittype><DALINK index="0" /><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<XDFFORMAT version="1.60">
  <XDFHEADER><flags>0x1</flags><deftitle>checksum test</deftitle><BASEOFFSET offset="0" subtract="0" />
    <DEFAULTS datasizeinbits="16" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />
    <REGION type="0xFFFFFFFF" startaddress="0x0" size="0x80000" regionflags="0x0" name="Binary File" desc="" />
    <CATEGORY index="0x0" name="Test" /></XDFHEADER>
  <XDFTABLE uniqueid="0x100" flags="0x0"><title>TESTMAP</title><description>test</description><CATEGORYMEM index="0" category="1" />
    ${ax("x", at, 4)}
    ${ax("y", at + 8, 3)}
    <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="${h(at + 16)}" mmedelementsizebits="16" mmedrowcount="3" mmedcolcount="4" mmedmajorstridebits="0" mmedminorstridebits="0" mmedtypeflags="0x02" />
      <units>x</units><decimalpl>0</decimalpl><min>0</min><max>65535</max><outputtype>1</outputtype><MATH equation="X"><VAR id="X" /></MATH></XDFAXIS>
  </XDFTABLE>
</XDFFORMAT>
`;
};

test("edits through ops.editFile get corrected checksums when the input checks out", needsXdfkit, async () => {
  // The map sits inside a TDI v4.1 region (0x60B80-0x6BFFC, sum stored at 0x6BFFC).
  const at = 0x61000, b = noise(41), dv = new DataView(b.buffer);
  [1000, 2000, 3000, 4000].forEach((v, i) => dv.setUint16(at + i * 2, v, true));
  [10, 20, 30].forEach((v, i) => dv.setUint16(at + 8 + i * 2, v, true));
  for (let i = 0; i < 12; i++) dv.setUint16(at + 16 + i * 2, 100 + i, true);
  const input = join(dir, "in.bin"), out = join(dir, "out.bin"), def = join(dir, "t.xdf");
  writeFileSync(input, valid("v41", b));
  writeFileSync(def, xdf(at));
  const edit = [{ map: "TESTMAP", cells: [{ row: 1, col: 1, value: 999 }] }];
  const r = await ops.editFile(input, out, edit, def);
  assert.deepEqual(r.checksums, { corrected: true, layout: "TDI v4.1", changed: 1, total: 11 });
  assert.match(r.warning, /Checksums corrected/);
  const o = new Uint8Array(readFileSync(out)), i = new Uint8Array(readFileSync(input));
  assert.equal(checksumDetect(o).layout, "v41");
  const d = diffs(i, o), cell = [at + 16, at + 17], store = [0x6bffc, 0x6bffd, 0x6bffe, 0x6bfff];
  assert.ok(d.some(k => cell.includes(k)) && d.some(k => store.includes(k)), d.map(k => k.toString(16)).join());
  assert.ok(d.every(k => cell.includes(k) || store.includes(k)), "only the cell and its region's checksum changed");
  // The same edit on an input whose checksums don't check out is saved as edited, and says so.
  const raw = join(dir, "raw.bin"), rawOut = join(dir, "raw-out.bin");
  writeFileSync(raw, b);
  const n = await ops.editFile(raw, rawOut, edit, def);
  assert.equal(n.checksums.corrected, false);
  assert.match(n.warning, /Checksums are NOT fixed/);
  assert.ok(diffs(b, new Uint8Array(readFileSync(rawOut))).every(k => cell.includes(k)));
});
