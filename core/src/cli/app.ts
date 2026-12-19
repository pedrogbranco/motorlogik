// @@CLI@@: @@NAME@@ from the command line, and (with `@@CLI@@ mcp`) as an MCP server for Claude.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as ops from "../core/ops.js";
import { mapText, CellEdit, MapDef } from "../core/maps.js";
// @@if me7@@
import { readFile } from "node:fs/promises";
// @@end@@

const VERSION = (() => { try { return JSON.parse(readFileSync(path.join(__dirname, "../../package.json"), "utf8")).version as string; } catch { return "?"; } })();

// @@if me7@@
const HELP = `@@CLI@@ ${VERSION}: maps, logs and the ECU for Bosch ME7.5, from the command line.
// @@else@@
const HELP = `@@CLI@@ ${VERSION}: maps and the ECU for @@ABOUT@@, from the command line.
// @@end@@

// @@if me7@@
Files
  @@CLI@@ info <file.bin>                    part number, software, and which maps @@NAME@@ found in it
  @@CLI@@ maps [category] [--file f.bin]     the maps @@NAME@@ knows, or the ones found in a file
  @@CLI@@ map <file.bin> <MAP>               one map as a table, with its axes
  @@CLI@@ diff <a.bin> <b.bin>               which maps differ, and bytes changed outside them
  @@CLI@@ set <file.bin> <MAP> <changes> -o <out.bin>
// @@else@@
@@HELP_ABOUT@@

Files (@@HELP_FILES@@)
  @@CLI@@ info <file.bin> [--def d]               part, hardware and software numbers, the maps found
  @@CLI@@ maps --file f.bin [--def d] [category]  the maps of a file (found in it, and from the definition)
  @@CLI@@ maps --def <definition> [category]      the maps a definition gives
  @@CLI@@ map <file.bin> <MAP> [--def d]          one map as a table, with its axes
  @@CLI@@ diff <a.bin> <b.bin> [--def d]          which maps differ, and bytes changed outside them
  @@CLI@@ set <file.bin> <MAP> <changes> [--def d] -o <out.bin>
// @@end@@
        changes: row,col=value ...  (1-based; one index for one-row maps; a bare value for a single value)
                 or --scale 1.05, --add 2, --set 0
  // @@if me7@@
        The input file is never changed. Checksums are not fixed: run ME7Sum before flashing.
  @@CLI@@ sensor <file.bin> [<part> | kPa:V,kPa:V] [-o <out.bin>]
                                           MAP sensor scaling (DSLGRAD, DSLOFS): what the file reads now,
                                           what a Bosch part or data-sheet end points need, and with -o, write it
  @@CLI@@ log <log.csv>                      summary of a log and what to look at
  // @@if dyno@@
  @@CLI@@ dyno <log> [<after-log>] [car options]
                                           virtual dyno: wheel power and torque against rpm from full-throttle
                                           pulls (ME7Logger or VCDS logs, CAN captures, OBD2 CSV), estimated crank
                                           power, and with a second log, before vs after. Reads logs only.
        --car <id> --engine <name> --awd   the car, for kerb weight and drag estimates (see dyno-cars)
        --mass <kg> --load <kg>            kerb weight (beats the estimate) and driver and fuel (default 90)
        --tyre 225/45R17 --gearbox <id>    gear and gearbox matching   --cda --crr   from your own coast-down
        --temp <°C> --pressure <hPa> --din ambient air, and DIN 70020 correction   --loss 0.15   drivetrain loss
  @@CLI@@ dyno-cars [words]                  cars with sourced kerb weight and drag figures, and their ids
  // @@end@@
  @@CLI@@ ecu-def <file.bin> [-o out.ecu] [--me7info path]
                                           .ecu logging definition, made by me7info (nyetlabs/me7-logger)
  // @@else@@
  // @@if checksum@@
        The input file is never changed. @@CHECKSUM_CLI@@
  @@CLI@@ checksum <file.bin>                     whether the file's checksums all match a known layout
  // @@else@@
        The input file is never changed. Checksums are NOT fixed: correct them with
        @@CHECKSUM_TOOL@@ before flashing.
  // @@end@@
  // @@end@@

// @@if me7@@
Software @@NAME@@ hasn't checked: maps are found automatically, and only where independent checks
agree; the rest are left out (info lists them). Add --def <definition> to info, maps, map, diff and
set to use your own definition instead: XDF, WinOLS KP or CSV, A2L or DAMOS (read with xdfkit).

ECU (--port COM3, or --port sim for the simulated ECU)
// @@else@@
ECU (--port COM3, or --port sim for the simulated ECU).
@@KW1281@@
// @@end@@
  @@CLI@@ ports                              serial ports; FTDI cables are marked
  @@CLI@@ ecu id --port P                    identification
  @@CLI@@ ecu dtc --port P [--clear]         fault codes (and clear them)
  @@CLI@@ ecu group <n> --port P             a measuring-value group
  // @@if me7@@
  @@CLI@@ ecu read --port P [-o folder] [--baud 124800]
                                           full flash read to a .bin
  @@CLI@@ ecu log --port P [--ecu file.ecu] [--seconds 30] [--sps 10] [-o folder]
                                           log variables to CSV
  // @@end@@

Share a definition for other software (community, not checked: github.com/pedrogbranco/motorlogik-definitions)
  @@CLI@@ prepare-definition <file.bin> --maps <maps.json> --made "how" [--author name] [-o out.mldef.json]
  @@CLI@@ prepare-definition <file.bin> --def <yours.xdf> --source S --confidence C --made "how" [-o ...]
                                           a .mldef.json for that read, checked against it, and the link to share it.
                                           Sources: found-in-file, stock-vs-tuned, code-analysis, own-logging,
                                           own-definition, other. Confidence: high, medium, low. Never share the read.
  @@CLI@@ check-definition <x.mldef.json> [file.bin]
                                           check a community definition, and whether it fits a read
  Open a .mldef.json like any definition, with --def.

  @@CLI@@ mcp                                run as an MCP server (stdio) for Claude Desktop
  Add --json to any command for machine-readable output.`;

interface Args { pos: string[]; flags: Record<string, string | true> }
function parse(argv: string[]): Args {
  const pos: string[] = [], flags: Record<string, string | true> = {};
  // @@if me7@@
  const takesValue = new Set(["o", "out", "port", "baud", "seconds", "sps", "ecu", "me7info", "scale", "add", "set", "def", "file", "maps", "source", "confidence", "made", "author"]);
  // @@else@@
  const takesValue = new Set(["o", "out", "port", "scale", "add", "set", "def", "file", "maps", "source", "confidence", "made", "author"]);
  // @@end@@
  // @@if dyno@@
  for (const k of ["car", "engine", "body", "mass", "load", "tyre", "gearbox", "final-drive", "loss", "cda", "crr", "temp", "pressure", "speed-factor"]) takesValue.add(k);
  // @@end@@
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = a.match(/^--?([a-z0-9-]+)(?:=(.*))?$/i);
    if (m && !/^-?\d/.test(a.slice(1))) {
      const k = m[1];
      if (m[2] != null) flags[k] = m[2];
      else if (takesValue.has(k) && i + 1 < argv.length) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}
const need = (v: string | undefined, what: string) => { if (!v) throw new Error(`Missing ${what}. See: @@CLI@@ help`); return v; };
const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);

function cellEdits(m: MapDef, tokens: string[]): CellEdit[] {
  return tokens.map(t => {
    if (/^-?\d+(\.\d+)?$/.test(t)) {
      if (m.nx * m.ny !== 1) throw new Error(`${m.n} has ${m.nx * m.ny} values: say which, as row,col=value.`);
      return { row: 1, col: 1, value: +t };
    }
    const x = t.match(/^(\d+)(?:,(\d+))?=(-?\d+(?:\.\d+)?)$/);
    if (!x) throw new Error(`Can't read "${t}": write row,col=value (1-based), for example 3,5=180.`);
    if (x[2] != null) return { row: +x[1], col: +x[2], value: +x[3] };
    if (m.ny === 1) return { row: 1, col: +x[1], value: +x[3] };
    if (m.nx === 1) return { row: +x[1], col: 1, value: +x[3] };
    throw new Error(`${m.n} has ${m.ny} rows and ${m.nx} columns: write row,col=value.`);
  });
}

const fmt = (v: number, d = 2) => (Number.isFinite(v) ? (+v.toFixed(d)).toString() : "–");

// @@if dyno@@
/* eslint-disable @typescript-eslint/no-explicit-any */
function dynoText(r: any): string {
  const one = (x: any, title = "") => {
    const L: string[] = [];
    if (title) L.push(title);
    L.push(`${path.basename(x.file)}: ${x.source.label}, ${x.source.rate} samples a second${x.vehicle ? `; car ${x.vehicle}` : ""}`);
    for (const u of x.used) L.push(`  ${(u.what + (u.estimated ? " (estimated)" : "")).padEnd(26)} ${u.value}${u.unit ? " " + u.unit : ""}  ${u.basis}`);
    x.pulls.forEach((p: any, i: number) => {
      L.push("", `${i === x.best ? "Best pull" : "Pull"} at ${p.startS} s: ${p.gear ? `gear ${p.gear}, ` : ""}${p.rpmFrom}-${p.rpmTo} rpm, ${p.kmhFrom}-${p.kmhTo} km/h, ${p.seconds} s`,
        `  Peak ${p.peakWheelPs} PS (${p.peakWheelKw} kW) at the wheels at ${p.peakPowerRpm} rpm, about ${p.peakCrankPsEst} PS at the crank (estimate)`,
        `  Peak ${p.peakWheelNm} Nm at the wheels (as engine torque) at ${p.peakTorqueRpm} rpm, about ${p.peakCrankNmEst} Nm at the crank (estimate)`);
      const ex = ["load", "boost", "timing", "knock", "lambda"].filter(k => p.curve.some((c: any) => k in c));
      L.push(`  ${["rpm", "wheel PS", "wheel Nm", "crank PS*", ...ex.map(k => (k === "boost" ? "boost bar" : k))].map(h => h.padStart(9)).join("")}`);
      for (const c of p.curve.filter((c: any) => c.rpm % 500 === 0 || c.rpm === p.peakPowerRpm || c.rpm === p.peakTorqueRpm))
        L.push(`  ${[c.rpm, c.wheelPs, c.wheelNm, c.crankPsEst, ...ex.map(k => c[k] ?? "–")].map(v => String(v).padStart(9)).join("")}`);
    });
    if (x.coastdown && !x.coastdown.error) L.push("", `Coast-down: CdA ${x.coastdown.cda} m², Crr ${x.coastdown.crr} from ${x.coastdown.runs.length} run(s)${x.coastdown.warnings.length ? "; " + x.coastdown.warnings.join(" ") : ""}`);
    if (x.gears?.matches?.length) L.push(`Gearboxes that fit: ${x.gears.matches.map((m: any) => `${m.id} (${m.worstErrorPct} %)`).join(", ")}`);
    if (x.notes.length) L.push("", ...x.notes.map((t: string) => `note  ${t}`));
    if (x.error) L.push("", x.error);
    return L.join("\n");
  };
  if (!("before" in r)) return one(r);
  const c = r.compare, L = [one(r.before, "BEFORE"), "", one(r.after, "AFTER"), ""];
  if (c.error) L.push(c.error);
  else {
    L.push(`Peak wheel power ${c.peak.beforePs} -> ${c.peak.afterPs} PS (${c.peak.deltaPs >= 0 ? "+" : ""}${c.peak.deltaPs} PS, ${c.peak.deltaPct >= 0 ? "+" : ""}${c.peak.deltaPct} %); torque ${c.peak.beforeNm} -> ${c.peak.afterNm} Nm (${c.peak.deltaNm >= 0 ? "+" : ""}${c.peak.deltaNm})`);
    L.push(`  ${["rpm", "before PS", "after PS", "delta PS", "delta %"].map(h => h.padStart(10)).join("")}`);
    for (const x of c.rows.filter((x: any) => x.rpm % 500 === 0)) L.push(`  ${[x.rpm, x.beforePs, x.afterPs, x.deltaPs, x.deltaPct].map(v => String(v).padStart(10)).join("")}`);
    L.push(...c.warnings.map((w: string) => `note  ${w}`));
  }
  return L.join("\n");
}
/* eslint-enable @typescript-eslint/no-explicit-any */
// @@end@@

async function main(argv: string[]): Promise<number> {
  const { pos, flags } = parse(argv), json = !!flags.json, out = (o: unknown, text: string) => console.log(json ? JSON.stringify(o, null, 2) : text);
  const [cmd, ...rest] = pos;
  if (!cmd || cmd === "help" || flags.help || flags.h) { console.log(HELP); return cmd || flags.help || flags.h ? 0 : 2; }
  if (cmd === "version" || flags.version || flags.v) { console.log(VERSION); return 0; }
  const port = str(flags.port) ?? "", trace = flags.trace ? (l: string) => console.error(l) : undefined;

  switch (cmd) {
    case "mcp": { const { serve } = await import("./mcp.js"); await serve(VERSION); return 0; }
    case "info": {
      const r = await ops.info(need(rest[0], "the .bin file"), str(flags.def));
      // @@if me7@@
      const miss = r.maps.missing.map(x => `    ${x.n.padEnd(10)} ${x.why}`);
      out(r, [`${path.basename(r.file)}`, `  Part number  ${r.partNumber || "not found"}`, `  Software     ${r.software || "not found"}`, `  Maps         ${r.maps.found}${r.maps.source === "auto" ? ` found automatically (${r.maps.auto.length})` : r.maps.source === "imported" ? " from " + r.maps.definition : " (checked)"}`,
        `  ${r.note}`, ...(r.community ? [`  ${r.community}`] : []), ...(miss.length ? ["  Left out:", ...miss] : [])].join("\n"));
      // @@else@@
      out(r, [`${path.basename(r.file)} (${r.sizeKB} KB)`, `  Part number  ${r.partNumber || "not found"}`, `  Hardware     ${r.hardware || "not found"}`,
        `  Software     ${r.software || "not found"}${r.softwareFrom === "next to the hardware number" ? "  (next to the hardware number)" : ""}`,
        ...(r.ecu !== undefined ? [`  ECU          ${r.ecu ? r.ecu + (r.dataset ? "  (" + r.dataset + ")" : "") : "not found"}`] : []),
        `  Maps         ${r.maps.definition ? `${r.maps.named} from ${r.maps.definition}, plus ${r.maps.found} found in the file` : r.maps.found ? `${r.maps.found} found in the file (${r.maps.foundMaps} maps, ${r.maps.foundCurves} curves), raw values` : "none found: give the definition for this software with --def"}`, `  ${r.note}`,
        ...("community" in r && r.community ? [`  ${r.community}`] : []), ...(r.warning ? [`  Warning: ${r.warning}`] : [])].join("\n"));
      // @@end@@
      return 0;
    }
    case "maps": {
      // @@if me7@@
      const r = await ops.listMaps(rest[0], str(flags.file), str(flags.def));
      out(r, r.map(m => `${m.name.padEnd(10)} ${m.category.padEnd(11)} ${m.size.padStart(5)}  ${m.title}${m.unit ? ` (${m.unit})` : ""}${m.auto ? "  [auto]" : ""}`).join("\n"));
      // @@else@@
      const r = await ops.listMaps(str(flags.def), rest[0], str(flags.file));
      out(r, r.map(m => `${m.name.padEnd(16)} ${m.category.padEnd(14)} ${m.size.padStart(5)}  ${m.address.padStart(8)}  ${m.title}${m.unit ? ` (${m.unit})` : ""}`).join("\n"));
      // @@end@@
      return 0;
    }
    case "map": {
      // @@if me7@@
      const r = await ops.getMap(need(rest[0], "the .bin file"), need(rest[1], "the map name"), str(flags.def));
      out(r, `${mapText(r)}\n\n${r.description}\nTip: ${r.advice}${"caution" in r ? `\nCaution: ${r.caution} (${r.foundBy})` : ""}`);
      // @@else@@
      const file = need(rest[0], "the .bin file"), name = need(rest[1], "the map name");
      const r = await ops.getMap(file, name, str(flags.def));
      out(r, `${mapText(r)}\n\nAddress ${r.address}, from ${r.definition}.${r.description ? "\n" + r.description : ""}${r.foundNote ? "\n" + r.foundNote : ""}${r.warning ? "\nWarning: " + r.warning : ""}`);
      // @@end@@
      return 0;
    }
    // @@if checksum@@
    case "checksum": {
      const r = ops.checksums(need(rest[0], "the .bin file"));
      const lines = [r.ok ? `${path.basename(r.file)}: every checksum matches the ${r.layout} layout.` : `${path.basename(r.file)}: ${r.why}`];
      for (const l of r.layouts) {
        lines.push(`  ${l.layout}: ${l.matching} of ${l.total} match`);
        for (const g of l.regions) lines.push(`    ${g.start.padEnd(8)} stored at ${g.store.padEnd(8)} ${g.stored.padEnd(11)} calculated ${g.calculated.padEnd(11)} ${g.ok ? "ok" : "differs"}`);
      }
      out(r, lines.join("\n"));
      return r.ok ? 0 : 1;
    }
    // @@end@@
    case "diff": {
      // @@if me7@@
      const r = await ops.compareFiles(need(rest[0], "the first .bin"), need(rest[1], "the second .bin"), str(flags.def));
      const lines = [`${path.basename(r.a.file)} (${r.a.software}) → ${path.basename(r.b.file)} (${r.b.software})`];
      if (!r.maps.length) lines.push("  No known map differs.");
      for (const m of r.maps) lines.push(`  ${m.name.padEnd(10)} ${String(m.cells).padStart(4)}/${String(m.total).padEnd(4)} cells, largest change ${fmt(m.maxChange, 3)} ${m.unit}  ${m.title}`);
      lines.push(`  ${r.bytes.bytes} bytes differ in ${r.bytes.ranges} place${r.bytes.ranges === 1 ? "" : "s"}; ${r.bytes.outsideMaps} of them outside the known maps${r.bytes.outsideMaps ? " (@@OUTSIDE@@)" : ""}.`);
      // @@else@@
      const a = need(rest[0], "the first .bin"), b = need(rest[1], "the second .bin");
      const r = await ops.compareFiles(a, b, str(flags.def));
      const lines = [`${path.basename(r.a.file)} (${r.a.software || "software not found"}) → ${path.basename(r.b.file)} (${r.b.software || "software not found"}), maps from ${r.definition}`];
      if (!r.maps.length) lines.push("  No map differs.");
      for (const m of r.maps) lines.push(`  ${m.name.padEnd(16)} ${String(m.cells).padStart(4)}/${String(m.total).padEnd(4)} cells, largest change ${fmt(m.maxChange, 3)} ${m.unit}  ${m.title}`);
      lines.push(`  ${r.bytes.bytes} bytes differ in ${r.bytes.ranges} place${r.bytes.ranges === 1 ? "" : "s"}; ${r.bytes.outsideMaps} of them outside the maps${r.bytes.outsideMaps ? " (@@OUTSIDE@@)" : ""}.`);
      if (r.bytes.sizesDiffer) lines.push("  The files have different sizes: only the length they share was compared.");
      // @@end@@
      if (r.note) lines.push("  " + r.note);
      out(r, lines.join("\n"));
      return 0;
    }
    case "set": {
      // @@if me7@@
      const input = need(rest[0], "the .bin file"), m = await ops.mapFor(input, need(rest[1], "the map name"), str(flags.def)), output = need(str(flags.o) ?? str(flags.out), "-o <out.bin>");
      // @@else@@
      const input = need(rest[0], "the .bin file"), name = need(rest[1], "the map name"), def = str(flags.def);
      const output = need(str(flags.o) ?? str(flags.out), "-o <out.bin>"), m = await ops.mapFor(input, name, def);
      // @@end@@
      const change: ops.Change = { map: m.n };
      if (flags.scale != null) change.scale = +str(flags.scale)!;
      else if (flags.add != null) change.add = +str(flags.add)!;
      else if (flags.set != null) change.set = +str(flags.set)!;
      else change.cells = cellEdits(m, rest.slice(2));
      if (!change.cells?.length && change.scale == null && change.add == null && change.set == null) throw new Error("Say what to change: row,col=value, or --scale, --add or --set.");
      // @@if me7@@
      const r = await ops.editFile(input, output, [change], str(flags.def));
      // @@else@@
      const r = await ops.editFile(input, output, [change], def);
      // @@end@@
      const ch = r.results[0].changed;
      out(r, [`${m.n}: ${ch.length} cell${ch.length === 1 ? "" : "s"} changed → ${r.output}`,
        ...ch.slice(0, 20).map(c => `  row ${c.row}, col ${c.col}: ${fmt(c.from, 4)} → ${fmt(c.to, 4)}${c.clamped ? "  (clamped to the map's range)" : ""}`),
        ...(ch.length > 20 ? [`  … and ${ch.length - 20} more`] : []), r.warning].join("\n"));
    // @@if me7@@
      return 0;
    }
    case "sensor": {
      const file = need(rest[0], "the .bin file"), q = rest[1], output = str(flags.o) ?? str(flags.out);
      const hpa = (x: number) => `${fmt(x, 1)} hPa`;
      if (output) {
        const r = ops.setSensor(file, output, need(q, "the sensor: a Bosch part number, or kPa:V,kPa:V"));
        out(r, [`MAP sensor ${r.sensor} → ${r.output}`,
          `  DSLGRAD ${fmt(r.changed.DSLGRAD.from, 3)} → ${fmt(r.changed.DSLGRAD.to, 3)} hPa/V`,
          `  DSLOFS  ${fmt(r.changed.DSLOFS.from, 3)} → ${fmt(r.changed.DSLOFS.to, 3)} hPa`,
          `  Reads ${hpa(r.range.fromHpa)} to ${hpa(r.range.toHpa)}${r.range.capped ? ` (the sensor goes to ${hpa(r.range.sensorTopHpa)}; the ECU stops there)` : ""}`,
          ...r.notes.map(n => `  ${n}`), r.warning].join("\n"));
        return 0;
      }
      const r = ops.sensorInfo(file, q), n = r.now;
      const lines = [`${path.basename(r.file)} (${r.software})`,
        `  Now     DSLGRAD ${fmt(n.gain, 3)} hPa/V, DSLOFS ${fmt(n.offset, 3)} hPa: reads ${hpa(n.readsAt040V)} at 0.40 V and ${hpa(n.readsAt465V)} at 4.65 V${n.readsAt465V >= r.ecuCeilingHpa ? " (the ECU's limit)" : ""}`,
        `          ${n.matches.length ? `matches ${n.matches.join(", ")}` : "matches none of the listed sensors"}`];
      if (r.plan) {
        const p = r.plan;
        lines.push(`  ${p.sensor}: ${p.curve.p1} to ${p.curve.p2} kPa at ${p.curve.u1} to ${p.curve.u2} V (${p.source})`,
          `  Needs   DSLGRAD ${fmt(p.scaling.gain, 3)} hPa/V, DSLOFS ${fmt(p.scaling.offset, 3)} hPa`,
          `  Reads ${hpa(p.range.fromHpa)} to ${hpa(p.range.toHpa)}${p.range.capped ? ` (the sensor goes to ${hpa(p.range.sensorTopHpa)})` : ""}`,
          `  Write it with: @@CLI@@ sensor <file.bin> "${p.sensor === "from data sheet" ? q : p.sensor}" -o <out.bin>`);
      } else {
        lines.push("", "  Bosch sensors @@NAME@@ knows:");
        for (const x of r.sensors) lines.push(`    ${x.pn}  ${String(x.p1).padStart(3)} to ${x.p2} kPa, ${x.u1.toFixed(2)} to ${x.u2.toFixed(2)} V${x.temp ? ", with air temperature" : ""}`);
      }
      lines.push("", ...r.notes.map(t => `  ${t}`));
      out(r, lines.join("\n"));
      return 0;
    }
    case "log": {
      const r = ops.logSummary(need(rest[0], "the log file"));
      const s = r.stats, row = (k: string, label: string) => (s[k] ? `  ${label.padEnd(18)} ${fmt(s[k].min)} to ${fmt(s[k].max)} ${s[k].unit}` : null);
      const mark = { ok: "ok   ", watch: "watch", problem: "FIX  " };
      out(r, [`${path.basename(r.file)}: ${r.rows} samples over ${fmt(r.seconds, 1)} s (${fmt(r.rate, 1)} a second), ${r.channels.length} variables`,
        row("rpm", "Engine speed"), row("boost", "Boost"), row("load", "Load"), row("lambda", "Lambda"), row("timing", "Timing"),
        row("wastegate", "Wastegate duty"), row("intakeAir", "Intake air"),
        r.wot ? `  Full throttle      ${r.wot.seconds} s, ${r.wot.rpmFrom} to ${r.wot.rpmTo} rpm` : null,
        "", ...r.findings.map(f => `${mark[f.level]} ${f.text}`)].filter(x => x !== null).join("\n"));
      return 0;
    }
    // @@if dyno@@
    case "dyno": {
      const n = (k: string) => { const v = str(flags[k]); if (v == null) return undefined; if (!Number.isFinite(+v)) throw new Error(`--${k} needs a number.`); return +v; };
      const set: ops.DynoSettings = { car: str(flags.car), engine: str(flags.engine), body: str(flags.body), awd: !!flags.awd, mass_kg: n("mass"), load_kg: n("load"),
        tyre: str(flags.tyre), gearbox: str(flags.gearbox), final_drive: n("final-drive"), drivetrain_loss: n("loss"), cda: n("cda"), crr: n("crr"),
        ambient_c: n("temp"), pressure_hpa: n("pressure"), speed_factor: n("speed-factor"), correction: flags.din ? "din70020" : "none", coastdown: !flags["no-coast"] };
      const r = ops.dyno(need(rest[0], "the log file"), set, rest[1]);
      out(r, dynoText(r));
      return "before" in r ? (r.before.error || r.after.error ? 1 : 0) : r.error ? 1 : 0;
    }
    case "dyno-cars": {
      const r = ops.dynoCars(rest.join(" "));
      out(r, r.length ? r.map(c => `${c.id.padEnd(40)} ${c.name}${c.engines.length ? `  (${c.engines.join(", ")})` : ""}`).join("\n") : "No car matches. Try fewer words, or give the kerb weight with --mass.");
      return 0;
    }
    // @@end@@
    case "ecu-def": {
      const bin = need(rest[0], "the .bin file"), o = str(flags.o) ?? str(flags.out) ?? path.basename(bin).replace(/\.bin$/i, "") + ".ecu";
      const r = await ops.makeEcuDef(bin, o, str(flags.me7info));
      out(r, `Wrote ${r.output}${r.log ? "\n" + r.log : ""}`);
    // @@end@@
      return 0;
    }
    case "prepare-definition": {
      const mapsFile = str(flags.maps);
      let maps: ops.PrepareInput["maps"];
      if (mapsFile) {
        try { maps = JSON.parse(readFileSync(mapsFile, "utf8")); } catch (e) { throw new Error(`Couldn't read ${mapsFile} as JSON: ${(e as Error).message}`); }
        if (!Array.isArray(maps)) maps = (maps as unknown as { maps?: ops.PrepareInput["maps"] }).maps;
      }
      const r = await ops.prepareDefinition({ file: need(rest[0], "the .bin file"), output: str(flags.o) ?? str(flags.out), maps, definition: str(flags.def),
        source: str(flags.source) as ops.PrepareInput["source"], confidence: str(flags.confidence) as ops.PrepareInput["confidence"], made: str(flags.made) ?? "", author: str(flags.author) });
      out(r, [`Wrote ${r.output}`, `  ${r.family} · software ${r.software || "not found"} · ${r.maps} maps${r.skipped.length ? ` (${r.skipped.length} skipped: ${r.skipped.slice(0, 5).map(x => `${x.n} ${x.why}`).join("; ")})` : ""}`,
        `  Share it: ${r.share}`, `  ${r.next}`].join("\n"));
      return 0;
    }
    case "check-definition": {
      const r = await ops.checkDefinition(need(rest[0], "the .mldef.json file"), rest[1]);
      out(r, [`${path.basename(r.file)}: a ${r.family} community definition, OK`, `  Made on      ${r.read.partNumber || "?"} · software ${r.read.software || "?"} · ${r.read.size} bytes`,
        `  By           ${r.author || "not given"}`, `  How          ${r.made || "not given"}`, `  Maps         ${r.maps}${r.skipped.length ? ` (${r.skipped.length} skipped)` : ""}`,
        ...(r.withoutSourceNote.length ? [`  No source given for: ${r.withoutSourceNote.slice(0, 10).join(", ")}`] : []),
        ...(r.warning ? [`  ${r.warning}`] : []), `  Share it: ${r.share}`].join("\n"));
      return 0;
    }
    case "ports": {
      const r = await ops.ports();
      out(r, r.length ? r.map(p => `${p.path.padEnd(8)} ${p.label}${p.ftdi ? "  (FTDI)" : ""}`).join("\n") : "No serial ports. Plug in the cable; FTDI-based KKL cables show up as a COM port.");
      return 0;
    }
    case "ecu": {
      const sub = rest[0];
      if (sub === "id") {
        const r = await ops.withEcu(port, "diag", s => s.identify(), trace);
        // @@if me7@@
        out(r, `Part number  ${r.partNumber}\nComponent    ${r.component}\nSoftware     ${r.software || "not reported"}`);
        // @@else@@
        out(r, `Part number  ${r.partNumber || "not reported"}\nComponent    ${r.component || "not reported"}\nSoftware     ${r.software || "not reported"}`);
        // @@end@@
      } else if (sub === "dtc") {
        const r = await ops.withEcu(port, "diag", s => (flags.clear ? s.clearDtcs() : s.readDtcs()), trace);
        out(r, (flags.clear ? "Cleared. Codes still stored:\n" : "") + (r.length ? r.map(d => `${d.code}  ${String(d.vag).padStart(5)}  ${d.text}`).join("\n") : "No fault codes."));
      } else if (sub === "group") {
        const n = +need(rest[1], "the group number");
        const r = await ops.withEcu(port, "diag", s => s.readGroup(n), trace);
      // @@if me7@@
        out(r, `Group ${n}${r.info ? ": " + r.info.name : ""}\n` + r.values.map((v, i) => `  ${(r.info?.fields[i] ?? `Field ${i + 1}`).padEnd(28)} ${v.value} ${v.unit}`).join("\n"));
      } else if (sub === "read") {
        const dir = str(flags.o) ?? str(flags.out) ?? ".", baud = +(str(flags.baud) ?? 124800);
        let last = 0;
        const r = await ops.withEcu(port, "read", s => s.readFlash(path.resolve(dir), baud, p => {
          if (json || Date.now() - last < 1000) return;
          last = Date.now();
          process.stderr.write(`\r${Math.floor(p.done / 1024)} of ${Math.floor(p.total / 1024)} KB · ${(p.bytesPerSec / 1024).toFixed(1)} KB/s   `);
        }), trace);
        if (!json) process.stderr.write("\n");
        out(r, `Read complete: ${r.path}\n  ${r.partNumber} · software ${r.software} · ${Math.round(r.seconds)} s${r.matchesEcu ? "" : "\n  The image's identification doesn't match what the ECU reported: check the file before using it."}`);
      } else if (sub === "log") {
        const ecuText = flags.ecu ? await readFile(str(flags.ecu)!, "utf8") : undefined;
        const secs = +(str(flags.seconds) ?? 30), dir = str(flags.o) ?? str(flags.out) ?? ".";
        const r = await ops.withEcu(port, "diag", s => new Promise<{ file: string; names: string[]; missing: string[]; rows: number }>((resolve, reject) => {
          let rows = -3, info: Awaited<ReturnType<typeof s.startLog>> | null = null;
          s.startLog({ ecuText, sps: +(str(flags.sps) ?? 10), dir: path.resolve(dir) }, t => { rows += t.split("\n").length - 1; if (!json) process.stderr.write(`\r${Math.max(0, rows)} samples   `); },
            err => (err ? reject(new Error(err)) : resolve({ ...info!, rows: Math.max(0, rows) })))
            .then(x => { info = x; setTimeout(() => s.stopLog(), secs * 1000); }, reject);
        }), trace);
        if (!json) process.stderr.write("\n");
        out(r, `Logged ${r.rows} samples of ${r.names.length} variables to ${r.file}${r.missing.length ? `\n  Not in the .ecu file: ${r.missing.join(", ")}` : ""}`);
      } else throw new Error("ecu needs id, dtc, group, read or log. See: @@CLI@@ help");
      // @@else@@
        out(r, `Group ${n}\n` + r.values.map((v, i) => `  ${`Field ${i + 1}`.padEnd(10)} ${v.value} ${v.unit}`).join("\n"));
      } else throw new Error("ecu needs id, dtc or group. See: @@CLI@@ help");
      // @@end@@
      return 0;
    }
    default:
      console.error(`@@CLI@@: no command "${cmd}". See: @@CLI@@ help`);
      return 2;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`@@CLI@@: ${(e as Error).message}`); process.exitCode = 1; });
}
export { main };
