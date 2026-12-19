// Kado sign-in: the user lends @@NAME@@ their own AI account through Kado (kado.bound.pt).
// OAuth authorization code + PKCE, no client secret. The consent screen opens in the
// @@if me7@@
// user's browser and comes back as a @@ID@@://kado/callback link. Tokens never reach
// @@else@@
// user's browser and comes back as an @@ID@@://kado/callback link. Tokens never reach
// @@end@@
// the page: they stay in this process, and on disk only encrypted by Windows (safeStorage).
import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";

// @@if me7@@
export const KADO_APP_ID = "app_3x4zxwzsnfqo";
// @@else@@
// @@NAME@@ needs its own Kado app (registered with the redirect below). Until its id is set here,
// sign-in is off and the page offers copying the map instead. Motorlogik ME7's Kado app id is not reused: its
// consent screen would name the wrong app.
export const KADO_APP_ID = "";
// @@end@@
export const KADO_REDIRECT = "@@ID@@://kado/callback";
const PORTAL = "https://kado.bound.pt";
const API = "https://core.kado.bound.pt";
const PROVIDER = "google"; // Kado's id for Gemini: the pass-through @@NAME@@ uses
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const SIGN_IN_TIMEOUT = 10 * 60_000;

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  granted_model_ids: Record<string, string[]>;
}
// @@if me7@@
export interface KadoStatus { signedIn: boolean; model: string | null; models: string[]; manageUrl: string }
// @@else@@
export interface KadoStatus { configured: boolean; signedIn: boolean; model: string | null; models: string[]; manageUrl: string }
// @@end@@

const b64url = (b: Buffer) => b.toString("base64url");
const file = () => path.join(app.getPath("userData"), "kado.json");
// The sign-in in progress, so the callback still finishes if the app was closed or restarted meanwhile.
const pendingFile = () => path.join(app.getPath("userData"), "kado-sign-in.json");

let tokens: Tokens | null = null;
let loaded = false;
let refreshing: Promise<Tokens> | null = null;
let pending: { state: string; verifier: string; done: (e: Error | null) => void; timer: NodeJS.Timeout } | null = null;
let onChange: () => void = () => {};
let onNotice: (n: { ok: boolean; message: string }) => void = () => {};

/** Tells the page when the sign-in state changes (signed in, out, or revoked). */
export function setChangeListener(f: () => void): void { onChange = f; }
/** Tells the page how a sign-in that no button is waiting for ended (the app was restarted meanwhile). */
export function setNoticeListener(f: (n: { ok: boolean; message: string }) => void): void { onNotice = f; }

async function savePending(p: { state: string; verifier: string } | null): Promise<void> {
  if (!p) { await fs.rm(pendingFile(), { force: true }); return; }
  if (!safeStorage.isEncryptionAvailable()) return;
  await fs.mkdir(path.dirname(pendingFile()), { recursive: true });
  await fs.writeFile(pendingFile(), safeStorage.encryptString(JSON.stringify({ ...p, at: Date.now() })));
}
async function loadPending(): Promise<{ state: string; verifier: string } | null> {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const p = JSON.parse(safeStorage.decryptString(await fs.readFile(pendingFile()))) as { state: string; verifier: string; at: number };
    return Date.now() - p.at < SIGN_IN_TIMEOUT ? p : null;
  } catch { return null; }
}

async function load(): Promise<Tokens | null> {
  if (loaded) return tokens;
  loaded = true;
  try {
    const raw = await fs.readFile(file());
    if (!safeStorage.isEncryptionAvailable()) return (tokens = null);
    tokens = JSON.parse(safeStorage.decryptString(raw)) as Tokens;
  } catch { tokens = null; }
  return tokens;
}

async function save(t: Tokens | null): Promise<void> {
  tokens = t;
  if (!t) { await fs.rm(file(), { force: true }); return; }
  // Without OS encryption the refresh token is kept in memory only: signed in until the app closes.
  if (!safeStorage.isEncryptionAvailable()) return;
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), safeStorage.encryptString(JSON.stringify(t)));
}

function models(t: Tokens | null): string[] { return t?.granted_model_ids?.[PROVIDER] ?? []; }
function pickModel(t: Tokens | null): string | null {
  const m = models(t);
  return m.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : m[0] ?? null;
}

export async function status(): Promise<KadoStatus> {
  const t = await load();
  // @@if me7@@
  return { signedIn: !!t, model: pickModel(t), models: models(t), manageUrl: `${PORTAL}/apps#${KADO_APP_ID}` };
  // @@else@@
  return { configured: !!KADO_APP_ID, signedIn: !!t, model: pickModel(t), models: models(t), manageUrl: `${PORTAL}/apps#${KADO_APP_ID}` };
  // @@end@@
}

/** A readable message from a Kado or Google error body. */
function describe(body: unknown, http: number): { code: string; message: string } {
  const b = body as { error?: unknown; error_description?: string } | null;
  if (b && typeof b.error === "string") return { code: b.error, message: b.error_description || b.error };
  const e = b?.error as { code?: unknown; status?: string; message?: string } | undefined;
  if (e) return { code: String(typeof e.code === "string" ? e.code : e.status ?? e.code ?? http), message: e.message || `HTTP ${http}` };
  return { code: String(http), message: `Kado answered HTTP ${http}.` };
}

async function tokenCall(body: Record<string, string>): Promise<Tokens> {
  const r = await fetch(`${API}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, app_id: KADO_APP_ID }),
  });
  const j = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (!r.ok || !j || typeof j.access_token !== "string") {
    const { code, message } = describe(j, r.status);
    throw Object.assign(new Error(message), { code });
  }
  return {
    access_token: j.access_token,
    refresh_token: String(j.refresh_token),
    expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000,
    granted_model_ids: (j.granted_model_ids as Record<string, string[]>) ?? {},
  };
}

/** Opens the consent screen in the browser; resolves once the callback link has been exchanged. */
export function signIn(): Promise<KadoStatus> {
  // @@if !me7@@
  if (!KADO_APP_ID) return Promise.reject(new Error("Kado sign-in isn't set up in this build of @@NAME@@ yet. Copy the map instead and paste it into any AI."));
  // @@end@@
  pending?.done(new Error("A new sign-in was started."));
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const url = new URL(`${PORTAL}/authorize`);
  url.search = new URLSearchParams({
    app_id: KADO_APP_ID, redirect_uri: KADO_REDIRECT, scopes: "chat:basic",
    state, code_challenge: challenge, code_challenge_method: "S256",
  }).toString();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => pending?.done(new Error("Sign-in timed out. Try again.")), SIGN_IN_TIMEOUT);
    pending = {
      state, verifier, timer,
      done: e => { clearTimeout(timer); pending = null; void savePending(null); if (e) reject(e); else status().then(resolve, reject); },
    };
    savePending({ state, verifier })
      .then(() => shell.openExternal(url.toString()))
      .catch(e => pending?.done(e as Error));
  });
}

// @@if me7@@
/** Handles a @@ID@@://kado/callback link. Returns false for links that aren't Kado's. */
// @@else@@
/** Handles an @@ID@@://kado/callback link. Returns false for links that aren't Kado's. */
// @@end@@
export function handleLink(link: string): boolean {
  let u: URL;
  try { u = new URL(link); } catch { return false; }
  if (u.protocol !== "@@ID@@:" || u.host !== "kado" || u.pathname !== "/callback") return false;
  void finish(u.searchParams);
  return true;
}

async function finish(q: URLSearchParams): Promise<void> {
  // Only a sign-in @@NAME@@ started may finish: the state ties the link to it. If the app was
  // restarted since, the button's promise is gone, so the outcome goes to the page as a notice.
  const live = pending && q.get("state") === pending.state ? pending : null;
  const saved = live ? null : await loadPending();
  const p = live ?? (saved && q.get("state") === saved.state ? saved : null);
  const end = (e: Error | null) => {
    if (live) { live.done(e); return; }
    void savePending(null);
    onNotice(e ? { ok: false, message: e.message } : { ok: true, message: "Signed in with Kado." });
  };
  if (!p) { onNotice({ ok: false, message: "That Kado sign-in link is from an earlier attempt. Click Sign in with Kado again." }); return; }
  const err = q.get("error"), code = q.get("code");
  if (err) { end(new Error(err === "access_denied" ? "Sign-in was cancelled in Kado." : `Kado refused the sign-in (${err}).`)); return; }
  if (!code) { end(new Error("Kado's answer had no code.")); return; }
  try {
    await save(await tokenCall({ grant_type: "authorization_code", code, code_verifier: p.verifier, redirect_uri: KADO_REDIRECT }));
    end(null);
    onChange();
  } catch (e) { end(e as Error); }
}

export async function signOut(): Promise<void> {
  await save(null);
  onChange();
}

/** A fresh access token. Refreshes are one at a time: reusing a rotated refresh token revokes everything. */
async function access(force = false): Promise<Tokens> {
  const t = await load();
  if (!t) throw Object.assign(new Error("Sign in with Kado first."), { code: "SIGNED_OUT" });
  if (!force && t.expires_at - Date.now() > 60_000) return t;
  refreshing ??= tokenCall({ grant_type: "refresh_token", refresh_token: t.refresh_token })
    .then(async n => { await save(n); return n; })
    .catch(async e => {
      if ((e as { code?: string }).code === "invalid_grant") { await save(null); onChange(); throw new Error("Your Kado sign-in has ended. Sign in again."); }
      throw e;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

const SYSTEM = [
  "You help tune @@KADO_ABOUT@@ in @@NAME@@, a map editor.",
  // @@if !me7@@
  "@@KADO_MAPS@@",
  // @@end@@
  "The user sends one map with its axes, values, a compare file and logged data, then a question.",
  "Answer from the data given. Say plainly when you are unsure, and never invent calibration values, sensor scaling or addresses.",
  // @@if me7@@
  "Point out risks to the engine (knock, lean mixture, overboost, exhaust temperature) when a change could cause them.",
  // @@else@@
  "Point out risks when a change could cause them: @@KADO_RISKS@@",
// @@if checksum@@
  "Saving corrects the checksums only when every checksum of the file as opened matches a known layout; the save message says so. Otherwise remind the user to correct them with @@CHECKSUM_TOOL@@ before flashing.",
// @@else@@
  "Remind the user that edited files need their checksums corrected with @@CHECKSUM_TOOL@@ before flashing.",
// @@end@@
  // @@end@@
  "Be brief and concrete.",
].join(" ");

/** Asks the granted Gemini model through Kado's pass-through. */
export async function ask(text: string): Promise<{ answer: string; model: string }> {
  if (typeof text !== "string" || !text.trim()) throw new Error("Nothing to ask.");
  if (text.length > 1_000_000) throw new Error("The question is too long for Kado (2 MB limit).");
  let t = await access();
  const model = pickModel(t);
  if (!model) throw new Error("Kado hasn't given @@NAME@@ a Gemini model. Change what @@NAME@@ can use in Kado.");
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: "user", parts: [{ text }] }],
  });
  const call = (tok: string) => fetch(`${API}/gemini/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": tok }, body,
  });
  let r = await call(t.access_token);
  if (r.status === 401) { t = await access(true); r = await call(t.access_token); } // TOKEN_STALE: the grant changed
  const j = await r.json().catch(() => null) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  } | null;
  if (!r.ok) {
    const { code, message } = describe(j, r.status);
    if (code === "GRANT_REVOKED" || code === "GRANT_MISSING") { await save(null); onChange(); throw new Error("@@NAME@@'s access was removed in Kado. Sign in again to restore it."); }
    if (code === "CREDENTIALS_INACTIVE") throw new Error("Kado can't use your Gemini key. Reconnect Google under Providers in Kado.");
    if (code === "MODEL_NOT_GRANTED") throw new Error(`You haven't let @@NAME@@ use ${model}. Change what @@NAME@@ can use in Kado.`);
    if (code === "APP_DISABLED") throw new Error("@@NAME@@ is waiting for Kado's review; only its developer can use it until then.");
    throw new Error(`${message} (${code})`);
  }
  if (j?.promptFeedback?.blockReason) throw new Error(`Gemini refused the question (${j.promptFeedback.blockReason}).`);
  const c = j?.candidates?.[0];
  const answer = (c?.content?.parts ?? []).filter(p => !p.thought && p.text).map(p => p.text).join("").trim();
  if (!answer) throw new Error(`Gemini gave no answer${c?.finishReason ? ` (${c.finishReason})` : ""}.`);
  return { answer, model };
}

export function manage(): Promise<void> { return shell.openExternal(`${PORTAL}/apps#${KADO_APP_ID}`); }
