// @@if me7@@
// The free tools the installer bundles (scripts/fetch-tools.mjs), run on a copy of the user's
// @@else@@
// The free tool the installer bundles (scripts/fetch-tools.mjs), run on a copy of the user's
// @@end@@
// file in a temporary folder:
// @@if me7@@
//   me7info (nyetlabs/me7-logger): its own map search, a third check for automatic detection;
//   xdfkit  (nyetlabs/xdfkit, LGPL-3.0): turns XDF, WinOLS KP/CSV, A2L and DAMOS into one JSON model.
// @@else@@
//   xdfkit (nyetlabs/xdfkit, LGPL-3.0): turns XDF, WinOLS KP/CSV, A2L and DAMOS into one JSON model.
// @@end@@

import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isSubmissionName, parseSubmission, sha256 } from "./community.js";

/** The bundled tools are .exe files on Windows only. */
export const EXE = process.platform === "win32" ? ".exe" : "";

// @@if me7@@
/** Where a bundled tool is: next to the app when installed, in resources/tools when run from the repo. */
export function toolPath(tool: "me7info" | "xdfkit"): string | null {
  const env = tool === "me7info" ? process.env.ME7INFO : process.env.XDFKIT;
// @@else@@
/** Where xdfkit is: next to the app when installed, in resources/tools when run from the repo. */
export function toolPath(): string | null {
  const env = process.env.XDFKIT;
// @@end@@
  if (env === "none") return null;
  if (env && existsSync(env)) return env;
  // @@if me7@@
  const rel = tool === "me7info" ? ["me7-logger", "me7info" + EXE] : ["xdfkit", "xdfkit" + EXE];
  // @@else@@
  const rel = ["xdfkit", "xdfkit" + EXE];
  // @@end@@
  const bases = [
    (process as { resourcesPath?: string }).resourcesPath && path.join((process as { resourcesPath?: string }).resourcesPath!, "tools"),
    path.join(__dirname, "..", "..", "..", "tools"),          // installed: resources/app.asar/build/core
    path.join(__dirname, "..", "..", "resources", "tools"),    // repo: build/core
  ].filter(Boolean) as string[];
  for (const b of bases) { const p = path.join(b, ...rel); if (existsSync(p)) return p; }
  return null;
}

function run(exe: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { cwd, timeout: 120000, windowsHide: true, maxBuffer: 32 << 20 }, (err, stdout, stderr) => {
      const log = (String(stdout) + "\n" + String(stderr)).trim();
      if (err) reject(new Error(`${path.basename(exe)} failed${log ? ": " + log.slice(0, 500) : "."}`));
      else resolve(log);
    });
  });
}

async function inTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "@@CLI@@-"));
  try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

// @@if me7@@
export type Me7infoHits = Record<string, { d: number; x: number | null; y: number | null }>;
const hex = (v: unknown) => (typeof v === "string" ? parseInt(v, 16) : typeof v === "number" ? v : NaN);

/** me7info's own map search on an image: where it thinks each map (and its axes) is. */
export async function me7infoHits(image: Uint8Array): Promise<Me7infoHits> {
  const exe = toolPath("me7info");
  if (!exe) throw new Error("me7info isn't installed with @@NAME@@.");
  return inTemp(async dir => {
    const bin = path.join(dir, "image.bin"), out = path.join(dir, "image.json");
    await fs.writeFile(bin, image);
    await run(exe, ["json", "-o", out, bin], dir);
    const model = JSON.parse(await fs.readFile(out, "utf8")) as { objects?: Record<string, unknown>[] };
    const hits: Me7infoHits = {};
    for (const o of model.objects || []) {
      const id = o.id as string, d = hex(o.address);
      if (!id || !Number.isFinite(d)) continue;
      const ax = (k: "x" | "y") => { const a = (o[k] as { address?: unknown } | undefined)?.address; const v = hex(a); return Number.isFinite(v) ? v : null; };
      hits[id] = { d, x: ax("x"), y: ax("y") };
    }
    return hits;
  });
}

// @@end@@
const DEF_EXT = /\.(xdf|kp|a2l|dam|csv|json|ya?ml)$/i;

/** Gives every map in an xdfkit model its own name: the page and the command line find maps by name.
 *  WinOLS map packs often leave the name empty (it is then in the description, "(KFMIRL) …") and keep
 *  the same map in several folders. An empty name comes from the description, else Map_ and the
 *  address; a name already taken (in any case) gets _2, _3 …
 *  Maps that have a name of their own are named first, so the plain name (the one ME7's notes go with)
 *  stays with the map that carries it, not with a copy named from its description. */
export function nameObjects<T extends { objects?: Record<string, unknown>[] }>(model: T): T {
  const used = new Set<string>(), objects = model.objects ?? [];
  const give = (o: Record<string, unknown>, base: string) => {
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base}_${i}`;
    used.add(n.toLowerCase());
    o.id = n;
  };
  const own = (o: Record<string, unknown>) => String(o.id || o.key || "").trim();
  for (const o of objects) if (own(o)) give(o, own(o));
  for (const o of objects) {
    if (own(o)) continue;
    const d = String(o.description ?? "").trim();
    give(o, d.match(/\(([A-Z][A-Z0-9_]*)\)/)?.[1] || (/^[A-Z][A-Z0-9_]+$/.test(d) ? d : "")
      || "Map_" + String(o.address ?? "").replace(/^0x/i, "").toUpperCase());
  }
  return model;
}

/** A definition file (XDF, KP, A2L, DAMOS, WinOLS CSV) as xdfkit's JSON model. With the image,
 *  xdfkit reads axis sizes stored in the file and checks the definition against it. */
export async function convertDefinition(def: Uint8Array, name: string, image?: Uint8Array): Promise<unknown> {
  // @@if me7@@
  const exe = toolPath("xdfkit");
  // @@else@@
  const exe = toolPath();
  // @@end@@
  if (!exe) throw new Error("xdfkit isn't installed with @@NAME@@.");
  // A community definition (motorlogik-definition/1): its card says which read it was made on;
  // the definition inside is an xdfkit model, checked by xdfkit like any other.
  if (isSubmissionName(name)) {
    const sub = parseSubmission(def, name);
    const { definition, ...card } = sub;
    const model = await convertDefinition(new TextEncoder().encode(JSON.stringify(definition)), name.replace(/\.mldef\.json$/i, ".json"), image) as Record<string, unknown>;
    const sameRead = image ? sha256(image) === card.read.sha256 : null;
    return { ...model, motorlogik: { ...card, sameRead } };
  }
  const ext = (name.match(DEF_EXT) || [""])[0].toLowerCase();
  if (!ext) throw new Error(`${name} isn't a definition @@NAME@@ can read: use an XDF, WinOLS KP or CSV, A2L or DAMOS file.`);
  return inTemp(async dir => {
    const inp = path.join(dir, "definition" + ext), out = path.join(dir, "model.json");
    await fs.writeFile(inp, def);
    const args = ["convert", "-f", "json", "--quiet", "--force"];
    if (image) { const bin = path.join(dir, "image.bin"); await fs.writeFile(bin, image); args.push("-i", bin); }
    try { await run(exe, [...args, inp, out], dir); }
    catch (e) { throw new Error(`Couldn't read ${name} as a definition. ${(e as Error).message}`); }
    const model = JSON.parse(await fs.readFile(out, "utf8")) as { objects?: unknown[] };
    if (!model.objects?.length) throw new Error(`${name} has no maps xdfkit could read.`);
    return nameObjects(model as { objects: Record<string, unknown>[] });
  });
}
