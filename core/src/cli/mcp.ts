// @@if me7@@
// `@@CLI@@ mcp`: @@NAME@@ as an MCP server over stdio (newline-delimited JSON-RPC 2.0), so Claude
// Desktop and other MCP clients can read maps, compare files, edit copies, read logs and talk
// to the ECU. stdout carries only protocol messages; anything else goes to stderr.
// @@else@@
// `@@CLI@@ mcp`: @@NAME@@ (@@ABOUT@@) as an MCP server over stdio (newline-delimited JSON-RPC 2.0), so Claude
// Desktop and other MCP clients can identify files, read maps from a definition, compare files,
// edit copies and talk to the ECU. stdout carries only protocol messages; anything else goes to stderr.
// @@end@@

import * as path from "node:path";
import * as readline from "node:readline";
import * as ops from "../core/ops.js";
import { mapText } from "../core/maps.js";
// @@if me7@@
import { readFile } from "node:fs/promises";
// @@end@@

type Json = Record<string, unknown>;
interface Tool { name: string; title: string; description: string; inputSchema: Json; annotations?: Json; run: (a: Json, progress: (done: number, total: number, msg: string) => void) => Promise<unknown> }

const S = (description: string) => ({ type: "string", description });
const FILE = (what: string) => S(`Absolute path of ${what}`);
const PORT = S('The cable\'s serial port, for example "COM3", or "sim" for the simulated ECU (safe to try).');
const obj = (props: Json, required: string[] = []) => ({ type: "object", properties: props, required, additionalProperties: false });
// @@if me7@@
const str = (a: Json, k: string) => { const v = a[k]; if (typeof v !== "string" || !v) throw new Error(`${k} is required.`); return v; };
// @@else@@
const str = (a: Json, k: string) => { const v = a[k]; if (typeof v !== "string" || !v) throw new Error(k === "definition" ? `definition is required. ${ops.NO_DEF}` : `${k} is required.`); return v; };
// @@end@@
const abs = (a: Json, k: string) => { const v = str(a, k); if (!path.isAbsolute(v)) throw new Error(`${k} must be an absolute path.`); return v; };
const RO = { readOnlyHint: true, openWorldHint: false };
const DEF = FILE("@@MCP_DEF@@");
// @@if !me7@@
const DEF_OPT = FILE("Optional: the definition for this file's software (@@FORMATS@@)");
// @@end@@
const opt = (a: Json, k: string) => (typeof a[k] === "string" && a[k] ? abs(a, k) : undefined);

const TOOLS: Tool[] = [
  { name: "bin_info", title: "Identify a flash image", description: "@@MCP_BIN_INFO@@",
  // @@if me7@@
    inputSchema: obj({ file: FILE("the .bin file"), definition: DEF }, ["file"]), annotations: RO, run: async a => ops.info(abs(a, "file"), opt(a, "definition")) },
  { name: "list_maps", title: "List known maps", description: "The calibration maps @@NAME@@ knows (name, title, category, unit, size, and the log variable that shows it working). Categories: Boost, Fuel, Air model, Ignition, Torque, Protection, Limits, Idle, Diagnostics.",
    inputSchema: obj({ category: S("Optional category to filter by"), file: FILE("Optional: a .bin, to list only the maps found in it"), definition: DEF }), annotations: RO,
    run: async a => ops.listMaps(a.category as string | undefined, opt(a, "file"), opt(a, "definition")) },
  { name: "read_map", title: "Read a map", description: "One map from a flash image: values with axes, what it does, and tuning advice. Rows follow the y axis and columns the x axis, both 1-based in edit_map.",
    inputSchema: obj({ file: FILE("the .bin file"), map: S("Map name, for example LDRXN, KFZW, KRKTE"), definition: DEF }, ["file", "map"]), annotations: RO,
  // @@else@@
    inputSchema: obj({ file: FILE("the .bin file"), definition: DEF_OPT }, ["file"]), annotations: RO,
    run: async a => ops.info(abs(a, "file"), opt(a, "definition")) },
  { name: "list_maps", title: "List a file's maps", description: "The calibration maps of a file (name, title, category, unit, size, address): the maps found in the file itself (found: true; raw values, names made of Map_ and @@FOUND_ADDR@@) and, with definition, the maps the definition names. Give file, definition, or both.",
    inputSchema: obj({ file: FILE("the .bin file"), definition: DEF, category: S("Optional category to filter by") }, []), annotations: RO,
    run: async a => ops.listMaps(opt(a, "definition"), a.category as string | undefined, opt(a, "file")) },
  { name: "read_map", title: "Read a map", description: "One map from a flash image: values with axes. Found maps (found: true) have raw values and axes, and @@NAME@@ doesn't know what they control: say so, and never guess. Rows follow the y axis and columns the x axis, both 1-based in edit_map.",
    inputSchema: obj({ file: FILE("the .bin file"), map: S("Map name, as list_maps gives it"), definition: DEF }, ["file", "map"]), annotations: RO,
  // @@end@@
    run: async a => { const r = await ops.getMap(abs(a, "file"), str(a, "map"), opt(a, "definition")); return { table: mapText(r), ...r }; } },
  // @@if me7@@
  { name: "compare_bins", title: "Compare two flash images", description: "Which known maps differ between two images (cells changed, largest change), and how many bytes differ outside the known maps.",
    inputSchema: obj({ a: FILE("the first (usually original) .bin"), b: FILE("the second (usually modified) .bin"), definition: DEF }, ["a", "b"]), annotations: RO,
  // @@else@@
  { name: "compare_bins", title: "Compare two flash images", description: "Which maps differ between two images (cells changed, largest change), and how many bytes differ outside them. With definition, both files are read with it.",
    inputSchema: obj({ a: FILE("the first (usually original) .bin"), b: FILE("the second (usually modified) .bin"), definition: DEF_OPT }, ["a", "b"]), annotations: RO,
  // @@end@@
    run: async a => ops.compareFiles(abs(a, "a"), abs(a, "b"), opt(a, "definition")) },
  // @@if me7@@
  { name: "edit_map", title: "Edit a map into a new file", description: "Changes one map and writes the result to a NEW file; the input is never modified. Give either cells (1-based row/col with new values), or scale (multiply every cell), add (add to every cell) or set (every cell to one value). Values are clamped to what the map can hold. Checksums are NOT fixed: the user must run ME7Sum (or @@NAME@@'s Flash screen) before flashing. Show the user what changed.",
  // @@else@@
// @@if checksum@@
  { name: "edit_map", title: "Edit a map into a new file", description: "Changes one map and writes the result to a NEW file; the input is never modified. Give either cells (1-based row/col with new values), or scale (multiply every cell), add (add to every cell) or set (every cell to one value). Values are clamped to what the map can hold. Checksums are corrected in the new file when every checksum of the input matches one known layout (see checksums in the result); otherwise they are NOT fixed and the user must correct them with @@CHECKSUM_TOOL@@ before flashing. Show the user what changed.",
// @@else@@
  { name: "edit_map", title: "Edit a map into a new file", description: "Changes one map and writes the result to a NEW file; the input is never modified. Give either cells (1-based row/col with new values), or scale (multiply every cell), add (add to every cell) or set (every cell to one value). Values are clamped to what the map can hold. Checksums are NOT fixed: the user must correct them with @@CHECKSUM_TOOL@@ before flashing. Show the user what changed.",
// @@end@@
  // @@end@@
    inputSchema: obj({
      // @@if me7@@
      input: FILE("the .bin to start from"), output: FILE("the new .bin to write (must differ from input)"), map: S("Map name"),
      // @@else@@
      input: FILE("the .bin to start from"), output: FILE("the new .bin to write (must differ from input)"), map: S("Map name, as list_maps gives it"),
      // @@end@@
      cells: { type: "array", items: obj({ row: { type: "integer", minimum: 1 }, col: { type: "integer", minimum: 1 }, value: { type: "number" } }, ["row", "col", "value"]) },
      scale: { type: "number" }, add: { type: "number" }, set: { type: "number" }, definition: DEF,
    }, ["input", "output", "map"]), annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async a => ops.editFile(abs(a, "input"), abs(a, "output"), [{ map: str(a, "map"), cells: a.cells as ops.Change["cells"], scale: a.scale as number, add: a.add as number, set: a.set as number }], opt(a, "definition")) },
  // @@if me7@@
  { name: "map_sensor", title: "MAP sensor scaling", description: "The boost (MAP) sensor scaling, DSLGRAD and DSLOFS: what the file reads now and which known sensor that matches, and for a sensor (a Bosch part number from the returned list, or data-sheet end points as \"kPa:V,kPa:V\", e.g. \"20:0.4,300:4.65\") the values it needs. With output, writes them to a NEW file. Never invent sensor figures: use a listed part or the user's data sheet. Tell the user the notes, above all that this software can't read boost above about 2560 hPa absolute with any sensor. Checksums are NOT fixed.",
    inputSchema: obj({ file: FILE("the .bin"), sensor: S("Bosch part number from the list, or kPa:V,kPa:V from the sensor's data sheet"), output: FILE("Optional: the new .bin to write the scaling to (must differ from file)") }, ["file"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async a => a.output ? ops.setSensor(abs(a, "file"), abs(a, "output"), str(a, "sensor")) : ops.sensorInfo(abs(a, "file"), a.sensor as string | undefined) },
  { name: "summarize_log", title: "Summarise a log", description: "Reads an ME7Logger-style CSV log and reports ranges (rpm, boost, load, lambda, timing, knock, temperatures), the full-throttle stretch, and findings: knock, lean mixture, boost over/undershoot, turbo at its limit, hot intake air.",
    inputSchema: obj({ file: FILE("the .csv log") }, ["file"]), annotations: RO, run: async a => ops.logSummary(abs(a, "file")) },
  // @@if dyno@@
  { name: "dyno", title: "Virtual dyno from a log", description: "Wheel power and torque against rpm from the full-throttle pulls in a log, with an estimated crank figure and, per 100 rpm, load, boost, timing, knock and lambda when the log has them. Reads ME7Logger CSV and VCDS measuring-block logs (K-line), CAN captures (candump, Vector ASC; VW PQ Motor_1 and Bremse_3) and OBD2 CSV logs. With after, analyses a second log too and compares the best pulls (before/after a map change). Settings the user skips are estimated (kerb weight and CdA from the car's sourced figures, then its body type, then generic values; a coast-down in the log gives CdA and Crr): the result lists every value used with estimated true/false and its basis. Always tell the user which values were estimated and that crank figures are estimates. Reads logs only.",
    inputSchema: obj({
      file: FILE("the log (the \"before\" one when comparing)"), after: FILE("Optional: a second log to compare with, e.g. after a map change"),
      car: S("Optional: the car's id from dyno_cars, for kerb weight and drag estimates"), engine: S("Optional: the engine as dyno_cars lists it, for a kerb weight per engine"),
      body: S("Optional: body type (hatch, estate, sedan, suv, coupe, cabrio, van, mpv, roadster, pickup, targa) when the car isn't listed"),
      awd: { type: "boolean", description: "Four-wheel drive (quattro, 4MOTION): heavier estimate and 15 % drivetrain loss" },
      mass_kg: { type: "number", description: "Kerb weight in kg, without driver (beats the estimate)" }, load_kg: { type: "number", description: "Driver, passengers and fuel above the kerb weight, kg (default 90)" },
      tyre: S("Tyre size like 225/45R17, for gears and gearbox matching"), gearbox: S("Optional: a gearbox id from the gearbox list (dyno result gears.matches)"),
      cda: { type: "number", description: "CdA in m² from the user's own coast-down" }, crr: { type: "number", description: "Rolling resistance coefficient from the user's own coast-down" },
      ambient_c: { type: "number", description: "Air temperature, °C (default 15)" }, pressure_hpa: { type: "number", description: "Air pressure, hPa (default: from the log, else 1013.25)" },
      correction: { type: "string", enum: ["none", "din70020"], description: "Correct power to DIN 70020 standard air" },
    }, ["file"]), annotations: RO,
    run: async a => {
      const { file: _f, after: _a, ...rest } = a;
      return ops.dyno(abs(a, "file"), rest as ops.DynoSettings, opt(a, "after"));
    } },
  { name: "dyno_cars", title: "Cars the dyno knows", description: "Cars (VW Group) with sourced kerb weight, drag coefficient and frontal area, by id, for the dyno's estimates. Search by words such as \"a3 8l\" or \"golf mk4\".",
    inputSchema: obj({ query: S("Words to search for") }), annotations: RO, run: async a => ops.dynoCars(typeof a.query === "string" ? a.query : "") },
  // @@end@@
  { name: "make_ecu_definition", title: "Make an .ecu logging definition", description: "Runs the user's me7info (from the open-source nyetlabs/me7-logger tools) to make the ME7Logger .ecu file for a flash image: where each loggable variable lives in that software. Needed to log a real ECU.",
    inputSchema: obj({ bin: FILE("the .bin"), output: FILE("the .ecu to write"), me7info: S("Optional path of me7info.exe, if it isn't on PATH or in ME7INFO") }, ["bin", "output"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async a => ops.makeEcuDef(abs(a, "bin"), abs(a, "output"), a.me7info as string | undefined) },
  // @@end@@
  { name: "prepare_definition", title: "Prepare a community definition",
    description: "Writes a Motorlogik community definition (motorlogik-definition/1, a .mldef.json) for one read, so the user can share maps for software @@NAME@@ doesn't know at github.com/pedrogbranco/motorlogik-definitions. Give either maps (plain descriptions you and the user worked out, for example by naming maps found in the file after comparing stock with a tuned file) or definition (the user's own XDF, KP, A2L or DAMOS file). Rules: never guess an address, size, byte order or scaling; describe only what the read shows; say where each map came from (source) and how sure you are (confidence), and be honest: low is fine. Don't use DAMOS, A2L or commercial definitions the user has no right to share. The file holds the read's part and software numbers and SHA-256, never the read. Every map is checked to lie inside the read, then xdfkit checks the whole definition. Returns the file and a link to share it; tell the user to paste or attach the .mldef.json there, never the read.",
    inputSchema: obj({
      file: FILE("the .bin read the definition is for"),
      maps: { type: "array", description: "Plain map descriptions. Each: name (letters, digits, _), title, category, address (hex like \"0x1D0010\"), rows and cols (default 1), bits (8 or 16), endian (\"little\" or \"big\": required for 16-bit, check it against the read), signed, factor and offset (physical = raw * factor + offset), unit, optional x and y axes (address, bits, endian, signed, factor, offset, unit), source (found-in-file, stock-vs-tuned, code-analysis, own-logging, own-definition, other), confidence (high, medium, low), note.",
        items: { type: "object", required: ["name", "address", "bits", "source", "confidence"] } },
      definition: FILE("Instead of maps: the user's own definition file for this read"),
      source: S("With definition: where its maps came from (found-in-file, stock-vs-tuned, code-analysis, own-logging, own-definition, other)"),
      confidence: S("With definition: high, medium or low"),
      made: S("How the definition was made, in a sentence or two: which tools, which files were compared, and that an AI helped if it did"),
      author: S("Optional: the name or GitHub user the user wants credited"),
      output: FILE("Optional: where to write the .mldef.json (default: next to the read)"),
    }, ["file", "made"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async a => ops.prepareDefinition({ file: abs(a, "file"), maps: a.maps as ops.PrepareInput["maps"], definition: opt(a, "definition"), source: a.source as ops.PrepareInput["source"],
      confidence: a.confidence as ops.PrepareInput["confidence"], made: String(a.made || ""), author: a.author as string | undefined, output: opt(a, "output") }) },
  { name: "check_definition", title: "Check a community definition", description: "Checks a Motorlogik community definition (.mldef.json): its card, its maps through xdfkit, and with file, whether it was made on that exact read or at least the same software. Community definitions are not checked by anyone: say so when you use their maps.",
    inputSchema: obj({ definition: FILE("the .mldef.json"), file: FILE("Optional: a .bin read to check it against") }, ["definition"]), annotations: RO,
    run: async a => ops.checkDefinition(abs(a, "definition"), opt(a, "file")) },
  { name: "list_ports", title: "List serial ports", description: "Serial ports on this computer; FTDI-based KKL cables are marked.", inputSchema: obj({}), annotations: RO, run: async () => ops.ports() },
  // @@if me7@@
  { name: "ecu_identify", title: "Identify the ECU", description: "Connects over the K-line and reads the ECU's part number, component and software version. The ignition must be on.",
  // @@else@@
  { name: "ecu_identify", title: "Identify the ECU", description: "Connects over the K-line with KWP2000 and reads the ECU's part number, component and software version. The ignition must be on. @@KW1281@@",
  // @@end@@
    inputSchema: obj({ port: PORT }, ["port"]), annotations: { readOnlyHint: true, openWorldHint: true }, run: async a => ops.withEcu(str(a, "port"), "diag", s => s.identify()) },
  // @@if me7@@
  { name: "ecu_read_faults", title: "Read fault codes", description: "Reads the stored fault codes with their descriptions.",
  // @@else@@
  { name: "ecu_read_faults", title: "Read fault codes", description: "Reads the stored fault codes over KWP2000. Not yet tested on @@ECUS@@.",
  // @@end@@
    inputSchema: obj({ port: PORT }, ["port"]), annotations: { readOnlyHint: true, openWorldHint: true }, run: async a => ops.withEcu(str(a, "port"), "diag", s => s.readDtcs()) },
  // @@if me7@@
  { name: "ecu_clear_faults", title: "Clear fault codes", description: "Clears the stored fault codes (and the readiness monitors with them), then reads what is still stored. Ask the user first.",
  // @@else@@
  { name: "ecu_clear_faults", title: "Clear fault codes", description: "Clears the stored fault codes, then reads what is still stored. Ask the user first. Not yet tested on @@ECUS@@.",
  // @@end@@
    inputSchema: obj({ port: PORT }, ["port"]), annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }, run: async a => ops.withEcu(str(a, "port"), "diag", s => s.clearDtcs()) },
  // @@if me7@@
  { name: "ecu_read_group", title: "Read a measuring group", description: "Reads one measuring-value group (VAG numbering, for example 1 basic values, 3 air mass, 20 knock retard, 31/32 lambda, 115 boost).",
  // @@else@@
  { name: "ecu_read_group", title: "Read a measuring group", description: "Reads one measuring-value group by number over KWP2000. @@NAME@@ has no labels for the fields; don't guess what they mean. Not yet tested on @@ECUS@@.",
  // @@end@@
    inputSchema: obj({ port: PORT, group: { type: "integer", minimum: 1, maximum: 255 } }, ["port", "group"]), annotations: { readOnlyHint: true, openWorldHint: true },
    run: async a => ops.withEcu(str(a, "port"), "diag", s => s.readGroup(a.group as number)) },
  // @@if me7@@
  { name: "ecu_log", title: "Log the engine", description: "Logs variables from the ECU's memory for some seconds into a CSV (about 2–5 samples a second on a real ECU), then summarises it. A real ECU needs the .ecu definition for its exact software; the simulated ECU has its own. Driving while logging needs a second person or a dyno.",
    inputSchema: obj({ port: PORT, seconds: { type: "number", minimum: 2, maximum: 120 }, ecu_file: FILE("the .ecu definition (not needed for sim)"), folder: FILE("the folder to save the log in") }, ["port", "seconds", "folder"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: async (a, progress) => {
      const ecuText = a.ecu_file ? await readFile(abs(a, "ecu_file"), "utf8") : undefined, secs = Math.min(120, Math.max(2, a.seconds as number));
      const r = await ops.withEcu(str(a, "port"), "diag", s => new Promise<{ file: string; missing: string[] }>((resolve, reject) => {
        let info: { file: string; missing: string[] } | null = null;
        const t0 = Date.now(), tick = setInterval(() => progress((Date.now() - t0) / 1000, secs, "logging"), 2000);
        s.startLog({ ecuText, dir: abs(a, "folder") }, () => {}, err => { clearInterval(tick); err ? reject(new Error(err)) : resolve(info!); })
          .then(x => { info = x; setTimeout(() => s.stopLog(), secs * 1000); }, e => { clearInterval(tick); reject(e); });
      }));
      return { ...r, summary: ops.logSummary(r.file) };
    } },
  { name: "ecu_read_flash", title: "Read the whole flash", description: "Reads the ECU's 1 MB flash (29F800 ECUs; 512 KB ECUs aren't supported for reading yet) to a .bin in the folder (named part number, software, date). Takes about 2 minutes at 124800 baud, over 10 minutes at 10400. Engine off, ignition on, battery charger recommended. Nothing is written to the ECU.",
    inputSchema: obj({ port: PORT, folder: FILE("the folder to save the read in"), baud: { type: "integer", enum: [124800, 52800, 38400, 10400] } }, ["port", "folder"]),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: async (a, progress) => ops.withEcu(str(a, "port"), "read", s => s.readFlash(abs(a, "folder"), (a.baud as number) || 124800, p => progress(p.done, p.total, `${Math.floor(p.done / 1024)} KB`))) },
  // @@end@@
];

// @@if me7@@
const INSTRUCTIONS = `@@NAME@@ tools for Bosch ME7.5 engine computers (VW/Audi 1.8T and similar). Files are full flash reads (.bin, 512 KB or 1 MB) and ME7Logger-style CSV logs; give absolute paths.
Start with bin_info for each file: it says which maps @@NAME@@ found. Software it hasn't checked gets only maps found automatically (two independent checks agree); say so to the user and suggest comparing with stock. If the user has a definition for the software (XDF, WinOLS KP or CSV, A2L, DAMOS), pass it as definition. Never guess a map's address or scaling.
Edits always go to a new file and never fix checksums: tell the user to fix them (ME7Sum, or @@NAME@@'s Flash screen) before flashing, and to keep the original read. Flashing is done in the @@NAME@@ app, not here.
ECU tools use a KKL cable on a COM port, or "sim" for the simulated ECU. Ask before clearing fault codes. Explain changes in terms of what the engine will do, and recommend logging after each change.`;
// @@else@@
const INSTRUCTIONS = `@@NAME@@ tools for @@ABOUT@@@@MCP_INTRO@@
@@MCP_MAPS@@
// @@if checksum@@
Edits always go to a new file. Its checksums are corrected only when every checksum of the input matches one known layout; edit_map says which. When it says they are NOT fixed, tell the user to correct them with @@CHECKSUM_TOOL@@ before flashing. Either way, tell the user to keep the original read. @@NAME@@ doesn't read or write the ECU's flash.
// @@else@@
Edits always go to a new file and never fix checksums: tell the user to correct them with @@CHECKSUM_TOOL@@ before flashing, and to keep the original read. @@NAME@@ doesn't read or write the ECU's flash.
// @@end@@
ECU tools use a KKL cable on a COM port, or "sim" for the simulated ECU. @@KW1281@@ Ask before clearing fault codes. Explain changes in terms of what the engine will do (@@MCP_RISKS@@), and recommend logging after each change.`;
// @@end@@

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

export async function serve(version: string): Promise<void> {
  const send = (m: Json): void => { process.stdout.write(JSON.stringify(m) + "\n"); };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  console.error(`@@CLI@@ ${version} MCP server ready on stdio`);

  const handle = async (msg: Json): Promise<void> => {
    const id = msg.id as string | number | undefined, method = msg.method as string, params = (msg.params ?? {}) as Json;
    if (id === undefined) return; // notifications: initialized, cancelled
    const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });
    switch (method) {
      case "initialize": {
        const want = params.protocolVersion as string;
        return reply({ protocolVersion: SUPPORTED.includes(want) ? want : SUPPORTED[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "@@PKG@@", title: "@@NAME@@", version }, instructions: INSTRUCTIONS });
      }
      case "ping": return reply({});
      case "tools/list": return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
      case "tools/call": {
        const tool = TOOLS.find(t => t.name === params.name);
        if (!tool) return fail(-32602, `Unknown tool ${String(params.name)}`);
        const token = (params._meta as Json | undefined)?.progressToken;
        const progress = (done: number, total: number, message: string) => { if (token !== undefined) send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: done, total, message } }); };
        try {
          const r = await tool.run((params.arguments ?? {}) as Json, progress);
          const { table, ...rest } = (r && typeof r === "object" && !Array.isArray(r) ? r : { value: r }) as { table?: string };
          return reply({ content: [{ type: "text", text: (table ? table + "\n\n" : "") + JSON.stringify(Array.isArray(r) ? r : rest, null, 1) }] });
        } catch (e) {
          return reply({ content: [{ type: "text", text: (e as Error).message }], isError: true });
        }
      }
      case "resources/list": return reply({ resources: [] });
      case "prompts/list": return reply({ prompts: [] });
      default: return fail(-32601, `Method not found: ${method}`);
    }
  };

  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Json;
    // Some shells put a byte-order mark before the first line.
    try { msg = JSON.parse(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
    const p = handle(msg).catch(e => console.error(e)).finally(() => pending.delete(p));
    pending.add(p);
  }
  await Promise.all(pending);
}
