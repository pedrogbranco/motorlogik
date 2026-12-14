// @@NAME@@ desktop app: main process.
// @@if me7@@
// The page (build/renderer/index.html) is the same one published as a Claude artifact.
// It talks to the computer through a small "desktop" API (files, programs, folders),
// which preload.ts exposes and this file implements over IPC.
import { app, BrowserWindow, ipcMain, nativeImage, shell, IpcMainInvokeEvent } from "electron";
import { ChildProcess, exec, spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
// @@else@@
// The page (build/renderer/index.html) also runs on its own in a browser.
// It talks to the computer through a small "desktop" API (files, folders, the definition
// converter, the ECU), which preload.ts exposes and this file implements over IPC.
import { app, BrowserWindow, ipcMain, nativeImage, shell } from "electron";
import { promises as fs } from "node:fs";
// @@end@@
import * as os from "node:os";
import * as path from "node:path";
import { EcuSession } from "../kline/session.js";
import { explainedError, Op } from "../kline/errors.js";
import * as kado from "./kado.js";
// @@if me7@@
import { convertDefinition, EXE, me7infoHits } from "../core/tools.js";
// @@else@@
import { convertDefinition } from "../core/tools.js";
// @@end@@

const PROTOCOL = "@@ID@@";
let win: BrowserWindow | null = null;
// @@if me7@@
const procs = new Map<string, ChildProcess>();
// @@end@@

/** Expands a leading ~ to the home folder, as the page writes "~/Documents/@@NAME@@". */
function expand(p: unknown): string {
  if (typeof p !== "string" || !p) throw new Error("A file path is required.");
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? path.join(os.homedir(), p.slice(1)) : p;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: "@@NAME@@",
    backgroundColor: "#0a0a0b",
    icon: path.join(__dirname, "../renderer/icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, "../renderer/index.html"));

  // Links open in the user's browser; the app window never leaves the page.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file:")) return;
    e.preventDefault();
    if (url.startsWith("https://")) shell.openExternal(url);
  });
  // @@if me7@@
  win.on("closed", () => {
    win = null;
    for (const p of procs.values()) p.kill();
    procs.clear();
  });
  // @@else@@
  win.on("closed", () => { win = null; });
  // @@end@@
}

/* ---------- files ---------- */
ipcMain.handle("fs:readFile", async (_e, p: string, enc?: string) => {
  const buf = await fs.readFile(expand(p));
  return enc ? buf.toString(enc as BufferEncoding) : new Uint8Array(buf);
});
ipcMain.handle("fs:writeFile", async (_e, p: string, data: string | Uint8Array, enc?: string) => {
  await fs.writeFile(expand(p), typeof data === "string" ? Buffer.from(data, (enc || "utf8") as BufferEncoding) : Buffer.from(data));
});
ipcMain.handle("fs:mkdir", async (_e, p: string, opts?: { recursive?: boolean }) => {
  await fs.mkdir(expand(p), { recursive: !!opts?.recursive });
});
ipcMain.handle("fs:exists", async (_e, p: string) => fs.access(expand(p)).then(() => true, () => false));
ipcMain.handle("fs:realpath", async (_e, p: string) => fs.realpath(expand(p)));
ipcMain.handle("fs:list", async (_e, p: string) => {
  const dir = expand(p);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const out = [];
  for (const name of names) {
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (st) out.push({ name, path: path.join(dir, name), size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() });
  }
  return out;
});
ipcMain.handle("shell:showItemInFolder", async (_e, p: string) => shell.showItemInFolder(path.resolve(expand(p))));

// @@if me7@@
/* ---------- programs (me7logger, ME7Sum) ---------- */
ipcMain.handle("cp:exec", (_e, cmd: string, opts?: { timeout?: number; cwd?: string }) =>
  new Promise(resolve => {
    exec(cmd, { timeout: opts?.timeout ?? 60000, cwd: opts?.cwd ? expand(opts.cwd) : undefined, windowsHide: true, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? err.message : "") });
    });
  }));

ipcMain.handle("cp:spawn", (e: IpcMainInvokeEvent, id: string, cmd: string, args: string[], opts?: { cwd?: string }) => {
  const send = (type: string, data?: unknown) => { if (!e.sender.isDestroyed()) e.sender.send("cp:event", { id, type, data }); };
  const p = spawn(expand(cmd), Array.isArray(args) ? args.map(String) : [], { cwd: opts?.cwd ? expand(opts.cwd) : undefined, windowsHide: true });
  procs.set(id, p);
  p.stdout?.on("data", d => send("stdout", d.toString("utf8")));
  p.stderr?.on("data", d => send("stderr", d.toString("utf8")));
  p.on("error", err => { procs.delete(id); send("error", { message: err.message }); });
  p.on("exit", code => { procs.delete(id); send("exit", code); });
  return { pid: p.pid ?? null };
});
ipcMain.handle("cp:kill", (_e, id: string) => { procs.get(id)?.kill(); });

// @@end@@
/* ---------- window ---------- */
ipcMain.handle("app:setIcon", (_e, dataUrl: string) => { win?.setIcon(nativeImage.createFromDataURL(dataUrl)); });
ipcMain.handle("app:info", () => ({
  version: app.getVersion(), platform: process.platform, packaged: app.isPackaged,
  // How Claude Desktop and the command line start @@NAME@@'s CLI / MCP server.
  exe: process.execPath, cli: path.join(app.getAppPath(), "build", "cli", "@@CLI@@.js"),
  // The .cmd wrapper and its PATH entry come with the Windows installer only.
  cmd: app.isPackaged && process.platform === "win32" ? path.join(process.resourcesPath, "bin", "@@CLI@@.cmd") : "",
  // @@if me7@@
  tools: bundledTools(),
  // @@end@@
}));

// @@if me7@@
/** The free ME7 tools the installer ships (scripts/fetch-tools.mjs), so the page needs no paths set. */
function bundledTools(): Record<string, string> {
  const base = app.isPackaged ? path.join(process.resourcesPath, "tools") : path.join(app.getAppPath(), "resources", "tools");
  const all: Record<string, string> = {
    sum: path.join(base, "me7sum", "me7sum" + EXE),
    me7info: path.join(base, "me7-logger", "me7info" + EXE),
    exe: path.join(base, "me7-logger", "me7logger" + EXE),
  };
  return Object.fromEntries(Object.entries(all).filter(([, p]) => existsSync(p)));
}

/* ---------- map definitions: me7info's search and definition import ---------- */
// @@else@@
/* ---------- map definitions: converted by the bundled xdfkit ---------- */
// @@end@@
const bytesOf = (v: unknown) => (v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer));
// @@if me7@@
ipcMain.handle("me7:info", (_e, image: Uint8Array) => plain(me7infoHits(bytesOf(image))));
// @@end@@
ipcMain.handle("defs:convert", (_e, def: Uint8Array, name: string, image?: Uint8Array) =>
  plain(convertDefinition(bytesOf(def), String(name || ""), image ? bytesOf(image) : undefined)));

/* ---------- Kado: the user's own AI account ---------- */
kado.setChangeListener(() => { void kado.status().then(s => win?.webContents.send("kado:changed", s)); });
kado.setNoticeListener(n => win?.webContents.send("kado:notice", n));
ipcMain.handle("kado:status", () => kado.status());
ipcMain.handle("kado:signIn", () => plain(kado.signIn()));
ipcMain.handle("kado:signOut", () => kado.signOut());
ipcMain.handle("kado:ask", (_e, text: string) => plain(kado.ask(String(text ?? ""))));
ipcMain.handle("kado:manage", () => kado.manage());

// @@if me7@@
/** A @@ID@@:// link: Kado's sign-in callback, or anything else for the page. */
// @@else@@
/** An @@ID@@:// link: Kado's sign-in callback, or anything else for the page. */
// @@end@@
function openLink(link: string): void {
  if (kado.handleLink(link)) return;
  win?.webContents.send("app:link", link);
}

/* ---------- ECU over the K-line ---------- */
// Errors cross IPC as plain messages so the page can show them as they are.
const ecu = new EcuSession(
  e => win?.webContents.send("ecu:trace", e),
  s => win?.webContents.send("ecu:state", s),
);
const plain = <T>(p: Promise<T>) => p.catch((e: Error) => { throw new Error(e.message); });
// ECU errors go to the page explained: a title and what to do.
const explained = <T>(op: Op, p: Promise<T>) => p.catch((e: unknown) => { throw explainedError(e, op); });
ipcMain.handle("ecu:ports", () => plain(ecu.ports()));
// @@if me7@@
ipcMain.handle("ecu:connect", (_e, o: { kind: "sim" | "serial"; path?: string; flashPath?: string; flash?: Uint8Array }) =>
  explained("connect", ecu.connect({ ...o, flashPath: o.flashPath ? expand(o.flashPath) : undefined })));
// @@else@@
ipcMain.handle("ecu:connect", (_e, o: { kind: "sim" | "serial"; path?: string }) =>
  explained("connect", ecu.connect({ kind: o?.kind === "serial" ? "serial" : "sim", path: o?.path })));
// @@end@@
ipcMain.handle("ecu:disconnect", () => plain(ecu.disconnect()));
ipcMain.handle("ecu:identify", () => explained("diag", ecu.identify()));
ipcMain.handle("ecu:readDtcs", () => explained("diag", ecu.readDtcs()));
ipcMain.handle("ecu:clearDtcs", () => explained("diag", ecu.clearDtcs()));
ipcMain.handle("ecu:readGroup", (_e, n: number) => explained("diag", ecu.readGroup(Number(n))));
// @@if me7@@
ipcMain.handle("ecu:readFlash", (_e, o: { dir: string; baud?: number }) =>
  explained("read", ecu.readFlash(expand(o.dir), Number(o.baud) || 124800, p => win?.webContents.send("ecu:progress", p))));
ipcMain.handle("ecu:abort", () => ecu.abort());
ipcMain.handle("ecu:startLog", (_e, o: { ecuText?: string; names?: string[]; sps?: number; dir: string }) =>
  explained("diag", ecu.startLog({ ...o, dir: expand(o.dir) },
    text => win?.webContents.send("ecu:log", text),
    error => win?.webContents.send("ecu:logEnd", error ? JSON.parse(explainedError(new Error(error), "diag").message.slice(6)) : null))));
ipcMain.handle("ecu:stopLog", () => ecu.stopLog());
// @@end@@
app.on("before-quit", () => { void ecu.disconnect(); });

/* ---------- start ---------- */
// @@if me7@@
// One window only; a second launch (or a @@ID@@:// link, such as Kado's sign-in callback) focuses it.
// @@else@@
// One window only; a second launch (or an @@ID@@:// link, such as Kado's sign-in callback) focuses it.
// @@end@@
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (process.defaultApp) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1] || ".")]);
  else app.setAsDefaultProtocolClient(PROTOCOL);
  app.on("second-instance", (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const link = argv.find(a => a.startsWith(`${PROTOCOL}://`));
    if (link) openLink(link);
  });
  app.on("open-url", (e, link) => { e.preventDefault(); openLink(link); });
  app.whenReady().then(() => {
    createWindow();
    // Started by a link while closed: a sign-in from a closed window can't finish, but other links can.
    const link = process.argv.find(a => a.startsWith(`${PROTOCOL}://`));
    if (link) win?.webContents.once("did-finish-load", () => openLink(link));
  });
  app.on("window-all-closed", () => app.quit());
}
