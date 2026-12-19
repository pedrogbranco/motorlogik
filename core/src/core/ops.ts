// The operations the command line and the MCP server offer, as plain functions that
// return data. Neither front end touches files or the ECU any other way.
// @@if !me7@@
// @@NAME@@ has no built-in maps. Without a definition it uses the maps it finds in the file itself
// (raw values, names from their address); a definition (@@FORMATS@@, converted by xdfkit) names and
// scales them, and adds the ones it can't find.
// @@end@@

// @@if me7@@
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
// @@else@@
import { readFileSync, writeFileSync } from "node:fs";
// @@end@@
import * as path from "node:path";
// @@if me7@@
import { allMaps, binInfo, builtinCatalog, byteDiff, categories, communityWarning, compare, detectCatalog, importedCatalog, mapCells, mapIn, readBin, readMap, writeCells, BinInfo, Catalog, CellEdit, MapDef, KNOWN_SW } from "./maps.js";
import { convertDefinition, me7infoHits } from "./tools.js";
import { readLog, summarize } from "./logs.js";
import { curveFrom, matching, maxReadable, range, readsAt, routineFound, scalingFor, scalingNow, sensors, writeScaling } from "./sensor.js";
// @@else@@
import { binInfo, communityWarning, identWarnings, byteDiff, compare, foundCatalog, importedCatalog, mapCells, mapIn, readBin, readMap, withFound, writeCells, BinInfo, Catalog, CellEdit, MapDef } from "./maps.js";
import { convertDefinition } from "./tools.js";
// @@end@@
import { EXT, FAMILY, STANDARD, fileName, modelFromPlain, parseSubmission, sha256, shareUrl, MapNote, PlainMap, Source, Confidence, SOURCES, CONFIDENCE } from "./community.js";
import { EcuSession } from "../kline/session.js";
import { listPorts } from "../kline/serial.js";
import { explain, Op } from "../kline/errors.js";

// @@if me7@@
/** The maps of one image: built in for checked software, from `def` (a definition file) when
 *  given, otherwise found automatically, with me7info's search as a third check when it's installed. */
export async function catalogFor(b: Uint8Array, i: BinInfo, def?: string): Promise<Catalog> {
  if (def) return importedCatalog(await convertDefinition(readFileSync(def), path.basename(def), b), path.basename(def), b.length);
  if (i.known) return builtinCatalog();
  let hits = null;
  try { hits = await me7infoHits(b); } catch { hits = null; }
  return detectCatalog(b, hits);
}
async function open(file: string, def?: string) {
  const b = readBin(file), i = binInfo(b);
  return { b, i, cat: await catalogFor(b, i, def) };
}
function source(cat: Catalog, i: BinInfo) {
  if (cat.kind === "verified") return "The built-in maps were checked against this software.";
  if (cat.kind === "imported") return `Maps from the definition ${cat.from}: ${cat.maps.length} maps.`;
  return `Software ${i.software || "unknown"} isn't one @@NAME@@ has checked (${KNOWN_SW.join(", ")}). It found ${cat.maps.length} of ${allMaps().length} maps where independent checks agree (${cat.me7info ? "code, stock bytes and me7info" : "code and stock bytes"}); compare each with stock before changing it. ${cat.missing.length} maps are left out because their place couldn't be confirmed. For all of them, give a definition for this software with --def.`;
}
const caution = (m: MapDef) => (m.auto ? { foundBy: m.auto, caution: "Found automatically, not from a checked definition: compare it with a stock file of the same software before changing it." } : {});
// @@else@@
export const NO_DEF = "@@NAME@@ has no built-in maps, so it needs the definition for this file's software (@@FORMATS@@) for anything it can't find in the file. It never guesses where a map is.";
export const FOUND_NOTE = "@@FOUND_NOTE@@";
export const CHECKSUMS = "Checksums are NOT fixed. Correct them with @@CHECKSUM_TOOL@@ before flashing: an ECU with wrong checksums may not start. Keep the original read.";
// @@end@@
// @@if checksum@@
type Fix = { ok: true; bytes: Uint8Array; layout: string; name: string; count: number; fixed: number } | { ok: false; why: string };
type ChecksumJs = {
  checksumReport(b: Uint8Array): { layout: string; name: string; ok: number; regions: { start: number; store: number; stored: number; calc: number }[] }[];
  checksumDetect(b: Uint8Array): { layout: string | null; name?: string; count?: number; why?: string };
  checksumFix(orig: Uint8Array, edited: Uint8Array): Fix;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sums = () => require(path.join(__dirname, "checksum.js")) as ChecksumJs;
const hex = (n: number) => "0x" + n.toString(16).toUpperCase();
/** The checksums of a file as it is: which layout all of them match, and each region. Changes nothing. */
export function checksums(file: string) {
  const b = readBin(file), d = sums().checksumDetect(b);
  return { file: path.resolve(file), layout: d.name ?? null, ok: !!d.layout, why: d.why ?? "",
    layouts: sums().checksumReport(b).map(r => ({ layout: r.name, matching: r.ok, total: r.regions.length,
      regions: r.regions.map(g => ({ start: hex(g.start), store: hex(g.store), stored: hex(g.stored), calculated: hex(g.calc), ok: g.stored === g.calc })) })) };
}
const fixNote = (f: Fix) => f.ok
  ? `Checksums corrected: all ${f.count} checksums of the input matched the ${f.name} layout; ${f.fixed} changed in the output, which was checked again. Keep the original read.`
  : `Checksums are NOT fixed: ${f.why} Correct them with @@CHECKSUM_TOOL@@ before flashing: an ECU with wrong checksums may not start. Keep the original read.`;
// @@end@@

// @@if !me7@@
/** The maps of one image: from the definition `def` (checked against that image by xdfkit) plus the
 *  maps found in the file that it doesn't cover; without `def`, only the maps found in the file. */
export async function catalogFor(b: Uint8Array, def?: string): Promise<Catalog> {
  if (!def) return foundCatalog(b);
  const name = path.basename(def);
  return withFound(importedCatalog(await convertDefinition(readFileSync(def), name, b), name, b.length), b);
}
async function open(file: string, def: string | undefined) {
  const b = readBin(file), i = binInfo(b);
  // Files without a VAG part number still open; info and bin_info carry the warning.
  return { b, i, cat: await catalogFor(b, def) };
}
const idNote = (i: BinInfo) => `Software ${i.software || "not found"}${i.softwareFrom === "next to the hardware number" ? " (a ten-digit number next to the hardware number, not a 1037 number: check it)" : ""}`;

/** Identification of a flash image, and with `def` the maps that definition gives it. */
// @@end@@
export async function info(file: string, def?: string) {
  // @@if me7@@
  const { i, cat } = await open(file, def);
  return {
    file: path.resolve(file), ...i,
    maps: { source: cat.kind, found: cat.maps.length, auto: cat.maps.filter(m => m.auto).map(m => m.n), missing: cat.missing, ...(cat.from ? { definition: cat.from } : {}), ...(cat.skipped?.length ? { skipped: cat.skipped.length } : {}) },
    note: source(cat, i),
    ...(cat.community ? { community: communityWarning(cat, i.software) } : {}),
  };
  // @@else@@
  const b = readBin(file), i = binInfo(b);
  const w = identWarnings(i), base = { file: path.resolve(file), ...i, sizeKB: b.length / 1024, ...(w.length ? { warning: w.join(" ") } : {}) };
  const cat = await catalogFor(b, def);
  const named = cat.maps.length - cat.found, two = cat.maps.filter(m => m.found && m.ny > 1).length;
  if (!def) {
    return { ...base, needsDefinition: true,
      maps: { source: "found", definition: null, named: 0, found: cat.found, foundMaps: two, foundCurves: cat.found - two, skipped: 0 },
      note: `${idNote(i)}${i.ecu ? `, ECU ${i.ecu}` : ""}. Found ${cat.found} maps in the file (${two} maps, ${cat.found - two} curves). ${cat.found ? FOUND_NOTE : NO_DEF} Give the definition with --def (command line) or definition (MCP).` };
  }
  return { ...base, needsDefinition: false,
    maps: { source: "definition", definition: cat.from, named, found: cat.found, foundMaps: two, foundCurves: cat.found - two, skipped: cat.skipped.length },
    note: `${idNote(i)}. Maps from the definition ${cat.from}: ${named}${cat.skipped.length ? `; ${cat.skipped.length} entries skipped (formulas, 32-bit or floating-point values, or outside the file)` : ""}. Plus ${cat.found} maps found in the file that the definition doesn't list (raw values). Check the definition is for this exact software before editing.`,
    ...(cat.community ? { community: communityWarning(cat, i.software) } : {}) };
  // @@end@@
}

// @@if me7@@
/** The maps @@NAME@@ knows, or with `file` the maps found in that file. */
export async function listMaps(category?: string, file?: string, def?: string) {
  const list = file ? (await open(file, def)).cat.maps : allMaps();
  const cats = [...new Set([...categories(), ...list.map(m => m.c)])];
  if (category && !cats.some(c => c.toLowerCase() === category.toLowerCase())) throw new Error(`No category ${category}. Categories: ${cats.join(", ")}.`);
  return list.filter(m => !category || m.c.toLowerCase() === category.toLowerCase())
    .map(m => ({ name: m.n, title: m.p, category: m.c, unit: m.u, size: m.ny > 1 ? `${m.ny}x${m.nx}` : String(m.nx), loggedAs: m.v, ...(m.auto ? { auto: true } : {}) }));
// @@else@@
/** The maps a definition gives, checked against `file` when one is given. */
export async function listMaps(def: string | undefined, category?: string, file?: string) {
  if (!def && !file) throw new Error("Give a .bin file (maps are found in it), a definition, or both.");
  const cat = file ? (await open(file, def)).cat : importedCatalog(await convertDefinition(readFileSync(def!), path.basename(def!)), path.basename(def!));
  const cats = [...new Set(cat.maps.map(m => m.c))];
  if (category && !cats.some(c => c.toLowerCase() === category.toLowerCase())) throw new Error(`No category ${category} in ${cat.from}. Categories: ${cats.join(", ")}.`);
  return cat.maps.filter(m => !category || m.c.toLowerCase() === category.toLowerCase())
    .map(m => ({ name: m.n, title: m.p, category: m.c, unit: m.u, size: m.ny > 1 ? `${m.ny}x${m.nx}` : String(m.nx), address: "0x" + m.a.toString(16).toUpperCase(), ...(m.found ? { found: true } : {}) }));
// @@end@@
}

/** A map's definition in a file (size, scaling), for checking edits before making them. */
// @@if me7@@
export async function mapFor(file: string, name: string, def?: string): Promise<MapDef> { return mapIn((await open(file, def)).cat, name); }
// @@else@@
export async function mapFor(file: string, name: string, def: string | undefined): Promise<MapDef> { return mapIn((await open(file, def)).cat, name); }
// @@end@@

// @@if me7@@
export async function getMap(file: string, name: string, def?: string) {
// @@else@@
export async function getMap(file: string, name: string, def: string | undefined) {
// @@end@@
  const { b, i, cat } = await open(file, def), m = mapIn(cat, name);
  // @@if me7@@
  return { software: i.software, source: cat.kind, ...caution(m), ...(m.community ? { community: m.community, communityWarning: communityWarning(cat, i.software) } : {}), ...readMap(b, m) };
  // @@else@@
  const w = identWarnings(i);
  return { software: i.software, definition: cat.from, ...(m.found ? { found: true, foundNote: FOUND_NOTE } : {}), ...(m.community ? { community: m.community, communityWarning: communityWarning(cat, i.software) } : {}), ...(w.length ? { warning: w.join(" ") } : {}), ...readMap(b, m) };
  // @@end@@
}

// @@if me7@@
export async function compareFiles(a: string, b: string, def?: string) {
// @@else@@
export async function compareFiles(a: string, b: string, def: string | undefined) {
// @@end@@
  const A = await open(a, def), B = await open(b, def);
  // @@if !me7@@
  const other = A.i.software && B.i.software && A.i.software !== B.i.software;
  // @@end@@
  return {
    // @@if me7@@
    a: { file: path.resolve(a), ...A.i, source: A.cat.kind }, b: { file: path.resolve(b), ...B.i, source: B.cat.kind },
    // @@else@@
    a: { file: path.resolve(a), ...A.i }, b: { file: path.resolve(b), ...B.i }, definition: A.cat.from,
    // @@end@@
    maps: compare(A.b, B.b, A.cat, B.cat), bytes: byteDiff(A.b, B.b, A.cat.maps),
    // @@if me7@@
    ...(A.cat.kind !== "verified" || B.cat.kind !== "verified" ? { note: "Only maps found in both files, with the same size and scaling, are compared." } : {}),
    // @@else@@
    ...(other ? { note: def
      ? `The files have different software (${A.i.software}, ${B.i.software}) but were read with one definition: maps may sit elsewhere in one of them, so these differences may be meaningless.`
      : `The files have different software (${A.i.software}, ${B.i.software})@@DIFF_SW@@` } : {}),
    // @@end@@
  };
}

export type Change = { map: string; cells?: CellEdit[]; scale?: number; add?: number; set?: number };
/** Applies changes to a copy of `input` and writes it to `output`. The input is never changed. */
// @@if me7@@
export async function editFile(input: string, output: string, changes: Change[], def?: string) {
// @@else@@
export async function editFile(input: string, output: string, changes: Change[], def: string | undefined) {
// @@end@@
  if (path.resolve(input).toLowerCase() === path.resolve(output).toLowerCase()) throw new Error("Write the edited image to a new file; the input stays as it is.");
  const { b, i, cat } = await open(input, def);
  // @@if me7@@
  const auto: string[] = [];
  // @@end@@
  // @@if checksum@@
  const orig = b.slice();
  // @@end@@
  const results = changes.map(ch => {
    const m = mapIn(cat, ch.map);
    // @@if me7@@
    if (m.auto) auto.push(m.n);
    // @@end@@
    const edits = ch.cells?.length ? ch.cells
      : ch.scale != null ? mapCells(b, m, v => v * ch.scale!)
      : ch.add != null ? mapCells(b, m, v => v + ch.add!)
      : ch.set != null ? mapCells(b, m, () => ch.set!)
      : null;
    if (!edits) throw new Error(`Say what to change in ${m.n}: cells, scale, add or set.`);
    return writeCells(b, m, edits);
  });
  // @@if checksum@@
  const fix = sums().checksumFix(orig, b);
  if (fix.ok) b.set(fix.bytes);
  // @@end@@
  writeFileSync(output, b);
  const clamped = results.flatMap(r => r.changed.filter(c => c.clamped).map(c => `${r.map} row ${c.row} column ${c.col}`));
// @@if me7@@
  return {
    output: path.resolve(output), software: i.software, results, clamped,
    warning: "Checksums are NOT fixed. Run ME7Sum on this file (or let @@NAME@@'s Flash screen check it) before flashing."
      + (auto.length ? ` ${auto.join(", ")} ${auto.length > 1 ? "were" : "was"} found automatically in software ${i.software}, not from a checked definition: compare with stock before flashing.` : cat.kind === "imported" ? ` Addresses from ${cat.from}.` : ""),
  };
}

/** MAP sensor scaling: what the file reads now and, for `sensor`, what it would be. Changes nothing. */
export function sensorInfo(file: string, sensor?: string) {
  const b = readBin(file), i = binInfo(b);
  if (!routineFound(b)) throw new Error(`This file doesn't have the sensor routine @@NAME@@ checked (software ${KNOWN_SW.join(" and ")}), so DSLGRAD may sit elsewhere in ${i.software || "it"}.`);
  const now = scalingNow(b), m = matching(now);
  const r = {
    file: path.resolve(file), software: i.software,
    now: { ...now, readsAt040V: readsAt(now, 0.4), readsAt465V: readsAt(now, 4.65), matches: m.map(x => x.pn) },
    ecuCeilingHpa: maxReadable(),
    plan: null as null | ReturnType<typeof sensorPlan>,
    sensors: sensors(),
    notes: sensorNotes(null),
  };
  if (sensor) { r.plan = sensorPlan(sensor); r.notes = sensorNotes(r.plan); }
  return r;
}
function sensorPlan(q: string) {
  const { curve, sensor } = curveFrom(q);
  return { sensor: sensor?.pn ?? "from data sheet", curve, scaling: scalingFor(curve), range: range(curve), temperature: sensor ? sensor.temp : null, source: sensor ? `Bosch catalogue "Pressure sensors", ${sensor.src}` : "your data sheet" };
}
function sensorNotes(plan: ReturnType<typeof sensorPlan> | null) {
  const n = [`This software can't hold a boost pressure above ${maxReadable().toFixed(0)} hPa absolute, whatever sensor is fitted: higher boost reads as ${maxReadable().toFixed(0)} hPa. A 2.5 bar sensor already reads up to about there, so a bigger sensor only helps once that limit is lifted, which takes a code change @@NAME@@ doesn't have.`];
  if (plan?.range.capped) n.push(`This sensor reads to ${plan.range.sensorTopHpa} hPa, but the ECU stops at ${maxReadable().toFixed(0)} hPa. Keep requested boost below that (LDRXN, KFLDHBN).`);
  if (plan && plan.curve.p1 > 20) n.push(`It reads nothing below ${plan.curve.p1 * 10} hPa absolute: check the place it's fitted never goes lower (an intake manifold at idle does).`);
  if (plan?.temperature === false) n.push("This sensor has no air temperature element: the ECU's intake air temperature input needs its own sensor.");
  if (plan?.temperature) n.push("The air temperature element isn't rescaled by this. After fitting it, compare intake air temperature with the outside temperature on a cold engine.");
  n.push("On a MAF-less tune the ECU works out airflow from this pressure, so fuelling follows it: log lambda after changing the sensor or its scaling.");
  return n;
}
/** Writes the scaling for `sensor` into a copy of `input` at `output`. */
export function setSensor(input: string, output: string, sensor: string) {
  if (path.resolve(input).toLowerCase() === path.resolve(output).toLowerCase()) throw new Error("Write the edited image to a new file; the input stays as it is.");
  const r = sensorInfo(input, sensor), b = readBin(input), changed = writeScaling(b, r.plan!.scaling);
  writeFileSync(output, b);
  return { output: path.resolve(output), software: r.software, sensor: r.plan!.sensor, changed, range: r.plan!.range, notes: r.notes,
    warning: "Checksums are NOT fixed. Run ME7Sum on this file (or let @@NAME@@'s Flash screen check it) before flashing." };
}

export function logSummary(file: string) { return { file: path.resolve(file), ...summarize(readLog(file)) }; }
// @@if dyno@@

/* The virtual dyno: the page's own code (build/core/dyno.js) and the sourced car and gearbox figures it
   estimates from (build/core/vehicles.json, gearboxes.json). It reads logs only; nothing goes to the ECU. */
export interface DynoSettings {
  car?: string; engine?: string; body?: string; awd?: boolean; mass_kg?: number; load_kg?: number; tyre?: string; gearbox?: string;
  final_drive?: number; drivetrain_loss?: number; cda?: number; crr?: number; ambient_c?: number; pressure_hpa?: number; speed_factor?: number;
  correction?: "none" | "din70020"; coastdown?: boolean;
}
/* eslint-disable @typescript-eslint/no-explicit-any */
type DynoLib = { readLog(text: string): any; analyse(run: any, s: DynoSettings, data: unknown): any; compare(a: any, b: any, labels?: string[]): any; cars(data: unknown): { id: string; name: string; engines: string[]; body: string[] }[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dynoLib = () => require(path.join(__dirname, "dyno.js")) as DynoLib;
let dynoData: { vehicles: unknown[]; gearboxes: unknown[] } | null = null;
const dynoFigures = () => (dynoData ??= {
  vehicles: JSON.parse(readFileSync(path.join(__dirname, "vehicles.json"), "utf8")).vehicles,
  gearboxes: JSON.parse(readFileSync(path.join(__dirname, "gearboxes.json"), "utf8")).gearboxes,
});
const dynoOne = (file: string, s: DynoSettings) => {
  const D = dynoLib(), r = D.analyse(D.readLog(readFileSync(file, "utf8")), s, dynoFigures());
  return { file: path.resolve(file), ...r };
};
/** Wheel power and torque against rpm from the full-throttle pulls in a log (ME7 K-line, VCDS, CAN or OBD2);
    with `after`, the same for a second log and the difference between the two best pulls. */
export function dyno(file: string, s: DynoSettings = {}, after?: string) {
  const a = dynoOne(file, s);
  if (!after) return a;
  const b = dynoOne(after, s);
  return { before: a, after: b, compare: a.error || b.error ? { error: a.error || b.error } : dynoLib().compare(a, b, ["before", "after"]) };
}
/** Cars the dyno has sourced kerb weight and drag figures for, by id, matching `query`. */
export function dynoCars(query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return dynoLib().cars(dynoFigures()).filter(c => words.every(w => `${c.id} ${c.name} ${c.engines.join(" ")}`.toLowerCase().includes(w)));
}
// @@end@@

/** Makes an ME7Logger .ecu file for a bin with the user's own me7info (from nyetlabs/me7-logger). */
export function makeEcuDef(bin: string, out: string, me7info?: string): Promise<{ output: string; log: string }> {
  readBin(bin);
  const exe = me7info || process.env.ME7INFO || "me7info";
  return new Promise((resolve, reject) => {
    const args = ["ecu", "-o", path.resolve(out), path.resolve(bin)];
    // Windows only starts .cmd/.bat wrappers through cmd.exe.
    const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(exe);
    const [file, argv, extra] = batch
      ? ["cmd.exe", ["/d", "/s", "/c", `"${[exe, ...args].map(a => `"${a}"`).join(" ")}"`], { windowsVerbatimArguments: true }]
      : [exe, args, {}];
    execFile(file, argv, { timeout: 120000, windowsHide: true, ...extra }, (err, stdout, stderr) => {
      const log = (stdout + "\n" + stderr).trim();
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
        reject(new Error(missing
          ? `Couldn't run ${exe}. Install me7info (part of the open-source me7-logger tools by nyetlabs) and give its path${me7info ? "" : " with --me7info or the ME7INFO variable"}.`
          : `me7info couldn't make the file (exit ${(err as { code?: number }).code ?? "?"}).${log ? " It said: " + log.slice(0, 600) : ""}`));
        return;
      }
      if (!existsSync(out)) { reject(new Error("me7info finished but wrote no file." + (log ? " It said: " + log.slice(0, 600) : ""))); return; }
      resolve({ output: path.resolve(out), log });
    });
  });
// @@else@@
  const raw = changes.some(ch => mapIn(cat, ch.map).found);
  return { output: path.resolve(output), software: i.software, definition: cat.from, results, clamped,
    // @@if checksum@@
    checksums: fix.ok ? { corrected: true, layout: fix.name, changed: fix.fixed, total: fix.count } : { corrected: false, why: fix.why },
    warning: [fixNote(fix), cat.kind === "imported" ? `Addresses from ${cat.from}.` : "", raw ? "Raw values changed in a map found in the file: @@NAME@@ doesn't know what it controls." : "", ...identWarnings(i)].filter(Boolean).join(" ") };
    // @@else@@
    warning: [CHECKSUMS, cat.kind === "imported" ? `Addresses from ${cat.from}.` : "", raw ? "Raw values changed in a map found in the file: @@NAME@@ doesn't know what it controls." : "", ...identWarnings(i)].filter(Boolean).join(" ") };
    // @@end@@
// @@end@@
}

/* ---------- ECU ---------- */
export const ports = () => listPorts();

/** Runs fn on a fresh connection, then disconnects. port is a COM port or "sim". */
export async function withEcu<T>(port: string, op: Op, fn: (s: EcuSession) => Promise<T>, trace?: (line: string) => void): Promise<T> {
  const s = new EcuSession(e => trace?.(`${e.kind.padEnd(5)} ${e.text}`), () => {});
  try {
    if (!port) throw new Error("Give the cable's port (for example COM3), or sim for the simulated ECU.");
    await s.connect(port.toLowerCase() === "sim" ? { kind: "sim" } : { kind: "serial", path: port });
    return await fn(s);
  } catch (e) {
    const x = explain(e, op);
    throw new Error(`${x.title}. ${x.detail}`);
  } finally {
    await s.disconnect().catch(() => {});
  }
}

/* ---------- community definitions (community.ts) ---------- */
export interface PrepareInput { file: string; output?: string; maps?: PlainMap[]; definition?: string; source?: Source; confidence?: Confidence; author?: string; made?: string }
/** A motorlogik-definition/1 file for one read: from plain map descriptions (written by a person or an
 *  AI) or from a definition file the user has, checked against the read by xdfkit and by @@NAME@@. */
export async function prepareDefinition(o: PrepareInput) {
  const b = readBin(o.file), i = binInfo(b), id = i as unknown as Record<string, string>;
  if (!o.made || o.made.trim().length < 10) throw new Error("Say how the definition was made (made): for example \"maps found by Motorlogik, named by comparing stock with a Stage 1 file\".");
  let model: Record<string, unknown>, notes: MapNote[];
  if (o.maps?.length) ({ model, notes } = modelFromPlain(o.maps, b.length));
  else if (o.definition) {
    if (!o.source || !SOURCES.includes(o.source)) throw new Error(`With a definition file, say where its maps came from (source: ${SOURCES.join(", ")}).`);
    if (!o.confidence || !CONFIDENCE.includes(o.confidence)) throw new Error("With a definition file, say how sure you are (confidence: high, medium or low).");
    model = await convertDefinition(readFileSync(o.definition), path.basename(o.definition), b) as Record<string, unknown>;
    delete model.stamp; delete model.provenance;
    notes = (model.objects as { id?: string; key?: string }[]).map(x => ({ name: String(x.id || x.key), source: o.source!, confidence: o.confidence! }));
  } else throw new Error("Give maps (plain map descriptions) or a definition file.");
  // xdfkit reads it back against the read: the same check every definition gets when it's opened.
  const checked = await convertDefinition(new TextEncoder().encode(JSON.stringify(model)), "definition.json", b) as Record<string, unknown>;
  const sub = {
    standard: STANDARD, family: FAMILY,
    read: { partNumber: i.partNumber || "", hardware: id.hardware || "", software: i.software || "", size: b.length, sha256: sha256(b) },
    author: (o.author || "").trim(), made: o.made.trim(), maps: notes, definition: model,
  };
  const cat = importedCatalog({ ...checked, motorlogik: { ...sub, sameRead: true } }, "check", b.length);
  const out = path.resolve(o.output || path.join(path.dirname(path.resolve(o.file)), fileName(sub)));
  if (!out.toLowerCase().endsWith(EXT)) throw new Error(`The output must end in ${EXT}.`);
  if (path.resolve(o.file) === out) throw new Error("The output can't be the read itself.");
  writeFileSync(out, JSON.stringify(sub, null, 2) + "\n");
  return {
    output: out, family: FAMILY, software: sub.read.software, partNumber: sub.read.partNumber, maps: cat.maps.length, skipped: cat.skipped ?? [],
    share: shareUrl(sub),
    next: `Check it with "@@CLI@@ check-definition", then share it: open the share link, paste or attach ${path.basename(out)}, and send. Never attach the read itself.`,
  };
}

/** Checks a motorlogik-definition/1 file, and with a read, whether it fits that read. */
export async function checkDefinition(def: string, file?: string) {
  const sub = parseSubmission(readFileSync(def), path.basename(def));
  const b = file ? readBin(file) : undefined;
  const model = await convertDefinition(readFileSync(def), path.basename(def), b) as Record<string, unknown>;
  const cat = importedCatalog(model, path.basename(def), b?.length ?? sub.read.size);
  const i = b ? binInfo(b) : null;
  const named = new Set(sub.maps.map(m => m.name.toLowerCase()));
  const noNote = cat.maps.filter(m => !named.has(m.n.toLowerCase())).map(m => m.n);
  return {
    file: path.resolve(def), family: sub.family, read: sub.read, author: sub.author, made: sub.made,
    maps: cat.maps.length, skipped: cat.skipped ?? [], withoutSourceNote: noNote,
    ...(i ? { readSoftware: i.software, sameRead: sha256(b!) === sub.read.sha256, warning: communityWarning(cat, i.software) } : {}),
    share: shareUrl(sub),
  };
}
