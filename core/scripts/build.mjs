// Builds one ECU family's app from the shared core. Run it in the app's folder (apps/me7, apps/edc15,
// apps/motronic): its family.json gives the names and texts for every @@KEY@@ in the core and the
// features it has; its ui/parts hold what the family does differently (ident.js, mapfind.js), its src
// any TypeScript only it has.
// Lines between @@if x@@ and @@end@@ (with @@else@@, and @@if !x@@ for "not") are kept only for
// families whose "features" list x. Each marker sits alone on its line, in a comment.
//   .gen/src, .gen/tsconfig.json   the core's TypeScript with the family's texts (tsc compiles it to build/)
//   .gen/test                      the core's tests, for this family
//   build/renderer/index.html      the desktop app's page, with fonts bundled for offline use
//   dist-web/index.html            the web page, with fonts from Google Fonts
//   build/core                     ident.js, defmodel.js and mapfind.js for the command line and MCP server;
//                                  with the "dyno" feature also dyno.js and its data (core/data)
//   resources/bin, resources/installer, LICENSE   what the installer needs, with the family's names
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const core = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = process.cwd();
const famFile = join(app, "family.json");
if (!existsSync(famFile)) throw new Error(`Run this in an app folder with a family.json (not ${app})`);
const F = JSON.parse(readFileSync(famFile, "utf8"));
const features = new Set(F.features ?? []);

// The feature blocks first, then the keys: a key inside a block the family drops needn't exist.
const cond = (s, where) => {
  const out = [], stack = [];
  s.split("\n").forEach((line, i) => {
    const m = line.match(/@@(if (!?)([a-z0-9-]+)|else|end)@@/);
    if (!m) { if (stack.every(Boolean)) out.push(line); return; }
    if (m[1] === "else") { if (!stack.length) throw new Error(`${where}:${i + 1}: @@else@@ outside a block`); stack.push(!stack.pop()); }
    else if (m[1] === "end") { if (!stack.length) throw new Error(`${where}:${i + 1}: @@end@@ outside a block`); stack.pop(); }
    else stack.push(features.has(m[3]) !== (m[2] === "!"));
  });
  if (stack.length) throw new Error(`${where}: a block has no @@end@@`);
  return out.join("\n");
};

// @@KEY@@ becomes the family's text, which may hold keys of its own. A key the family lacks stops the build.
const fillKeys = (s, where) => s.replace(/@@([A-Z0-9_]+)@@/g, (_, k) => {
  if (!(k in F)) throw new Error(`${where}: family.json has no ${k}`);
  return fillKeys(F[k], `${where} (${k})`);
});
const fill = (s, where) => fillKeys(cond(s, where), where);
const files = dir => readdirSync(dir).flatMap(n => statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]);
const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

// TypeScript: the command line keeps the family's name (build/cli/<cli>.js).
const gen = join(app, ".gen");
rmSync(gen, { recursive: true, force: true });
for (const f of files(join(core, "src"))) {
  const rel = relative(join(core, "src"), f).replace(/\\/g, "/").replace(/^cli\/app\.ts$/, `cli/${F.CLI}.ts`);
  put(join(gen, "src", rel), fill(readFileSync(f, "utf8"), `core/src/${rel}`));
}
// TypeScript only this family has (apps/<family>/src) joins the core's; it may not replace a core file.
if (existsSync(join(app, "src"))) for (const f of files(join(app, "src"))) {
  const rel = relative(join(app, "src"), f).replace(/\\/g, "/");
  if (existsSync(join(gen, "src", rel))) throw new Error(`src/${rel} is in the core too: change the core instead`);
  put(join(gen, "src", rel), fill(readFileSync(f, "utf8"), `src/${rel}`));
}
const ts = JSON.parse(readFileSync(join(core, "tsconfig.json"), "utf8"));
put(join(gen, "tsconfig.json"), JSON.stringify({ ...ts, compilerOptions: { ...ts.compilerOptions, rootDir: "src", outDir: "../build" } }, null, 2));

// The core's tests, run from .gen/test: they reach the build one folder further up.
for (const f of files(join(core, "test")))
  put(join(gen, "test", relative(join(core, "test"), f)), fill(readFileSync(f, "utf8"), `core/test/${relative(join(core, "test"), f)}`).replaceAll('"../build/', '"../../build/'));

// The page. <!--#include x.html--> and /*#include x.js*/ pull in ui/parts/x: the app's own first, then the core's.
const part = n => [join(app, "ui/parts", n), join(core, "ui/parts", n)].find(existsSync)
  ?? (() => { throw new Error(`No ui/parts/${n} in the app or the core`); })();
const include = s => s.replace(/<!--#include ([\w.-]+)-->|\/\*#include ([\w.-]+)\*\//g, (_, a, b) =>
  include(cond(readFileSync(part(a || b), "utf8"), `ui/parts/${a || b}`).replace(/\s+$/, "")));
let web = fillKeys(include(cond(readFileSync(join(core, "ui/editor.tpl.html"), "utf8"), "ui/editor.tpl.html")), "ui/editor.tpl.html");
// Built-in maps: the family's own ui/editor_defs.json; the core's has none. "pageData" puts more JSON in
// the page the same way: {"SIGS": "ui/me7sigs.json"} replaces /*SIGS*/null.
const coreDefs = join(core, "ui/editor_defs.json");
if (JSON.parse(readFileSync(coreDefs, "utf8")).maps.length) throw new Error("core/ui/editor_defs.json must have no maps: built-in maps belong to a family");
const data = { DEFS: existsSync(join(app, "ui/editor_defs.json")) ? join(app, "ui/editor_defs.json") : coreDefs,
  ...Object.fromEntries(Object.entries(F.pageData ?? {}).map(([k, v]) => [k, join(app, v)])) };
for (const [k, f] of Object.entries(data)) {
  if (!web.includes(`/*${k}*/null`)) throw new Error(`ui/editor.tpl.html has no /*${k}*/null marker`);
  const json = readFileSync(f, "utf8").trim().replaceAll("<", "\\u003c");
  web = web.replace(`/*${k}*/null`, () => json);
}
// The virtual dyno (feature "dyno"): the page gets the sourced car and gearbox figures it needs for its
// estimates, without the notes and tooth counts the command line keeps (core/data, copied to build/core).
const dynoData = () => {
  const d = n => JSON.parse(readFileSync(join(core, "data", n), "utf8"));
  const vehicles = d("vehicles.json").vehicles.map(v => ({ id: v.id, make: v.make, model: v.model, generation: v.generation, body: v.body, kerb_kg: v.kerb_kg,
    per_engine: v.per_engine, cd: v.cd, cd_range: v.cd_range, frontal_area_m2: v.frontal_area_m2, width_mm: v.width_mm, height_mm: v.height_mm,
    confidence: v.confidence, sources: (v.sources || []).map(x => x.url).filter(Boolean) }));
  const gearboxes = d("gearboxes.json").gearboxes.map(g => ({ id: g.id, make: g.make, family: g.family, code: g.code, ratios: g.ratios,
    final_drive: g.final_drive, final_per_gear: g.final_per_gear, used_in: (g.used_in || []).slice(0, 2), confidence: g.confidence }));
  return { vehicles, gearboxes };
};
if (features.has("dyno")) {
  if (!web.includes("/*DYNODATA*/null")) throw new Error("ui/editor.tpl.html has no /*DYNODATA*/null marker");
  const json = JSON.stringify(dynoData()).replaceAll("<", "\\u003c");
  web = web.replace("/*DYNODATA*/null", () => json);
}

// Syntax-check every inline script, so a broken page never ships.
for (const [, js] of web.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(js, { filename: "index.html" });

const fontLinks = /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^>]*>\n?/g;
if ((web.match(fontLinks) || []).length !== 2) throw new Error("Expected two Google Fonts links in the template");
const page = web.replace(fontLinks, "").replace("</title>", '</title>\n<link rel="stylesheet" href="fonts/fonts.css">');
put(join(app, "dist-web/index.html"), web);
put(join(app, "build/renderer/index.html"), page);
if (!existsSync(join(core, "ui/fonts/fonts.css"))) throw new Error("Run `pnpm fonts` first: core/ui/fonts/fonts.css is missing");
cpSync(join(core, "ui/fonts"), join(app, "build/renderer/fonts"), { recursive: true });
cpSync(join(app, "resources/icon.png"), join(app, "build/renderer/icon.png"));

// The command line and MCP server identify files, read definitions and find maps with the page's own code.
// "coreFiles" adds the family's own: {"defs.json": "ui/editor_defs.json"} copies that file to build/core/defs.json.
for (const n of ["ident.js", "mapfind.js", "defmodel.js", "checksum.js"]) {
  const f = [join(app, "ui/parts", n), join(core, "ui/parts", n)].find(existsSync);
  if (f) put(join(app, "build/core", n), fill(readFileSync(f, "utf8"), `ui/parts/${n}`));
}
for (const [n, f] of Object.entries(F.coreFiles ?? {})) put(join(app, "build/core", n), readFileSync(join(app, f), "utf8"));
if (features.has("dyno")) {
  put(join(app, "build/core/dyno.js"), fill(readFileSync(join(core, "ui/parts/dyno.js"), "utf8"), "ui/parts/dyno.js"));
  for (const n of ["vehicles.json", "gearboxes.json"]) cpSync(join(core, "data", n), join(app, "build/core", n));
}

// Installer pieces with the family's names, and the licence the installer shows.
put(join(app, "resources/bin", `${F.CLI}.cmd`), fill(readFileSync(join(core, "resources/bin/app.cmd"), "utf8"), "resources/bin/app.cmd"));
for (const f of files(join(core, "resources/installer")))
  put(join(app, "resources/installer", relative(join(core, "resources/installer"), f)), fill(readFileSync(f, "utf8"), relative(core, f)));
cpSync(join(core, "..", "LICENSE"), join(app, "LICENSE"));

console.log(`${F.NAME}: page ok (app ${page.length} bytes, web ${web.length} bytes), sources in .gen`);
