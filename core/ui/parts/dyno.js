/* Virtual dyno: wheel power and torque against rpm from a logged full-throttle pull, plus an
   estimated crank figure. Shared by the page (Log tab) and the command line and MCP server
   (build/core/dyno.js). It only reads logs: nothing here talks to an ECU or a car.

   Inputs, best first (readLog finds out which one it was given):
    - K-line: ME7 RAM logs (ME7Logger-style CSV: nmot_w, vfzg_w, wped_w, rl_w, pvdks_w, pssol_w,
      zwout, lamsoni_w...) and KWP1281/KWP2000 measuring-block logs (VCDS CSV).
    - CAN broadcast captures (candump, Vector ASC, or CSV of time, id and data bytes): VW PQ
      Motor_1 0x280 (rpm, pedal, the ECU's torque) and Bremse_3 0x4A0 (four wheel speeds).
      Bit positions as in opendbc vw_pq.dbc.
    - OBD2 PID logs (CSV from an OBD app, wide or one PID per row): rpm, speed, pedal or throttle.

   During a pull in one gear the wheels push the car with
     F = m_eff·a + ½·ρ·CdA·v² + Crr·m·g,   m_eff = m·(1.04 + 0.0025·overall_ratio²)
   and wheel power is F·v. The acceleration is a least-squares (Savitzky-Golay) slope of the
   speed over a short window; where the speed signal is coarse or slow (K-line, OBD) the speed
   comes from rpm instead, scaled by the pull's own rpm per km/h, which is constant in one gear.
   Power is the median per 100 rpm bin. CdA and Crr come from a coast-down in the log when there
   is one; otherwise, like the kerb weight, from the car's sourced figures (core/data/vehicles.json),
   then the median of its body type, then a generic value, and every result says which. */
const DYNO = (() => {
 const G = 9.80665, PS_W = 735.49875;
 const GENERIC = {cda: 0.70, crr: 0.012, load: 90, temp: 15, hpa: 1013.25, tyre: "205/55R16"};
 const LOSS = {awd: 0.15, other: 0.12};
 const AREA_FILL = 0.84, EU_DRIVER_KG = 75, MEDIAN_MIN = 5, MEDIAN_SKIP = ["Porsche", "Bentley", "Lamborghini"];
 // VW PQ drivetrain CAN (opendbc vw_pq.dbc): Intel byte order, start = least significant bit.
 const PQ = {
  rpm: {id: 0x280, start: 16, len: 16, scale: 0.25},        // Motor_1 Motordrehzahl
  pedal: {id: 0x280, start: 40, len: 8, scale: 0.4},        // Motor_1 Fahrpedalwert_oder_Drosselklapp
  tq: {id: 0x280, start: 8, len: 8, scale: 0.39},           // Motor_1 inneres_Motor_Moment, % of max
  clutch: {id: 0x280, start: 3, len: 1, scale: 1},          // Motor_1 Kupplungsschalter
  wheels: {id: 0x4A0, starts: [1, 17, 33, 49], len: 15, scale: 0.01}, // Bremse_3 Radgeschw VL VR HL HR, km/h
 };

 /* ---------- small helpers ---------- */
 const fin = Number.isFinite;
 const median = a => { const s = a.filter(fin).sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
 const rd = (v, d = 1) => (fin(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
 const norm = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "");
 function tyreCircumference(size, rolling = 0.97) {
  // Rolling circumference in metres from "225/45R17" or "225/45 ZR17 91Y": the loaded radius is about 0.97 of the free one.
  const m = String(size || "").toUpperCase().match(/(\d{3})\s*\/\s*(\d{2})\s*[A-Z]*\s*R?\s*(\d{2}(?:\.\d)?)/);
  if (!m) return null;
  return (Math.PI * (+m[3] * 25.4 + (2 * +m[1] * +m[2]) / 100) / 1000) * rolling;
 }
 const airDensity = (tempC, hpa) => (hpa * 100) / (287.05 * (tempC + 273.15));
 /** DIN 70020 correction of measured power to 1013 hPa and 20 °C. */
 const din70020 = (tempC, hpa) => (1013 / hpa) * Math.sqrt((tempC + 273) / 293);

 /* ---------- reading logs ---------- */
 // A run: what one log holds for the dyno. Every channel keeps its own timestamps ({t, v}).
 const series = (t, v) => { const p = []; for (let i = 0; i < t.length; i++) if (fin(t[i]) && fin(v[i])) p.push([t[i], v[i]]); p.sort((a, b) => a[0] - b[0]); return {t: p.map(x => x[0]), v: p.map(x => x[1])}; };
 function tsec(s) {
  if (s == null || s === "") return NaN;
  const n = +String(s).replace(",", ".");
  if (fin(n)) return n;
  const m = String(s).match(/(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)\s*$/);
  return m ? (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3].replace(",", ".") : NaN;
 }
 // Channel names, best first: ME7 variables, then VCDS measuring-block labels, then OBD app names and PIDs.
 const NAMES = {
  rpm: [/^nmot_w$/, /^nmot$/, /^engine ?speed$/, /^engine ?rpm$/, /^rpm$/, /^motordrehzahl$/, /^(0x)?0c$/],
  speed: [/^vfzg_w$/, /^vfzg$/, /^vehicle ?speed$/, /^speed \(obd\)$/, /^speed$/, /^road speed$/, /^fahrzeuggeschwindigkeit$/, /^(0x)?0d$/],
  pedal: [/^wped_w$/, /^wped$/, /^accelerator pedal position(?: d)?$/, /^relative accelerator pedal position$/, /^accelerator(?: pedal)?$/, /^pedal(?: position)?$/, /^(0x)?49$/, /^(0x)?5a$/],
  throttle: [/^wdkba$/, /^throttle valve angle$/, /^throttle(?: position)?$/, /^absolute throttle position(?: b)?$/, /^(0x)?11$/],
  gear: [/^gangi$/, /^gear$/],
  load: [/^rl_w$/, /^rl$/, /^engine load$/, /^calculated (?:engine )?load(?: value)?$/, /^load$/, /^(0x)?04$/],
  boost: [/^pvdks_w$/, /^pvds_w$/, /^boost pressure \(actual\)$/, /^absolute pressure \(actual\)$/, /^intake manifold (?:absolute )?pressure$/, /^(0x)?0b$/],
  boostTarget: [/^pssol_w$/, /^plsol_w$/, /^boost pressure \(specified\)$/, /^absolute pressure \(specified\)$/],
  timing: [/^zwout$/, /^zwist$/, /^ignition timing(?: angle)?$/, /^timing advance$/, /^(0x)?0e$/],
  lambda: [/^lamsoni_w$/, /^lamsoni$/, /^lambda control bank 1 \(actual\)$/, /^lambda \(actual\)$/, /^lambda$/],
  lambdaTarget: [/^lamsbg_w$/, /^lamsbg$/, /^lambda control bank 1 \(specified\)$/, /^lambda \(specified\)$/, /^commanded equivalence ratio$/],
  iat: [/^tans$/, /^intake air temp(?:erature)?$/, /^iat$/, /^(0x)?0f$/],
  ambient: [/^pus_w$/, /^pu_w$/, /^barometric pressure$/, /^(0x)?33$/],
  tq: [/^mi_w$/],
 };
 const KNOCK = [/^dwkrz_\d$/, /^wkr_\d$/, /(?:timing|ignition|knock) retard/];
 // A column name as written, without its unit in brackets, and without anything in brackets.
 const forms = n => { const a = String(n).toLowerCase().replace(/\s+/g, " ").trim(); return [a, a.replace(/\s*[([][^)\]]*[)\]]\s*$/, ""), a.replace(/\s*[([][^)\]]*[)\]]/g, "").trim()]; };
 function pickChannels(cols) { // cols: [{name, alias?, unit, s: {t, v}}]
  const ch = {}, used = new Set();
  for (const [k, res] of Object.entries(NAMES))
   for (const re of res) {
    const c = cols.find(c => !used.has(c) && c.s.t.length && [...forms(c.name), ...(c.alias ? forms(c.alias) : [])].some(f => re.test(f)));
    if (c) { ch[k] = {...c.s, name: c.name, unit: c.unit || ""}; used.add(c); break; }
   }
  const kn = cols.filter(c => !used.has(c) && c.s.t.length && forms(c.name).some(f => KNOCK.some(re => re.test(f))));
  if (kn.length) ch.knock = kn.map(c => ({...c.s, name: c.name}));
  return ch;
 }
 function splitter(line) {
  const sep = line.includes(";") ? ";" : line.includes("\t") ? "\t" : ",";
  return l => l.split(sep).map(x => x.trim().replace(/^"|"$/g, "").trim()).map(x => (sep === ";" ? x.replace(/^(-?\d+),(\d+)$/, "$1.$2") : x));
 }
 const isNum = x => x !== "" && fin(+x);
 const isTime = x => x !== "" && fin(tsec(x));

 /** VCDS measuring-block CSV: each group has its own TIME column. */
 function readVcds(lines) {
  const g = lines.findIndex(l => /Group A:/i.test(l));
  const split = splitter(lines[g + 1] || lines[g]);
  const head = [];
  let i = g + 1;
  for (; i < lines.length; i++) { const c = split(lines[i]); if (c.slice(1).filter(isNum).length >= 2) break; if (c.some(x => x)) head.push(c); }
  if (!head.length || i >= lines.length) throw new Error("No data rows in this VCDS log.");
  const units = head.length > 1 ? head[head.length - 1] : [], names = head.length > 1 ? head.slice(0, -1) : head;
  const width = Math.max(...head.map(r => r.length));
  const timeCol = j => head.some(r => /^(time|stamp)/i.test(r[j] || ""));
  const rows = lines.slice(i).map(split).filter(c => c.slice(1).some(isNum));
  const cols = [];
  let tc = -1;
  for (let j = 0; j < width; j++) {
   if (timeCol(j)) { tc = j; continue; }
   const name = names.map(r => r[j] || "").join(" ").replace(/\s+/g, " ").trim();
   if (tc < 0 || !name || /^marker$/i.test(name)) continue;
   cols.push({name, unit: units[j] || "", s: series(rows.map(r => tsec(r[tc])), rows.map(r => +r[j]))});
  }
  if (tc < 0) throw new Error("This VCDS log has no TIME columns.");
  return {kind: "kline", label: "KWP measuring blocks (VCDS)", cols};
 }

 /** CSV with a header row: ME7Logger (names, units, aliases), an OBD app (wide), or one PID per row. */
 function readCsv(lines) {
  const h = lines.findIndex(l => { const c = l.split(/[,;\t]/).map(x => x.trim().replace(/^"|"$/g, "")); return c.length >= 2 && (/^(time ?stamp|time|zeit|seconds|sec|t)$/i.test(c[0]) || c.filter(x => x).every(x => !isNum(x))); });
  if (h < 0) throw new Error("No header row: this isn't a CSV log the dyno can read.");
  const split = splitter(lines[h]), names = split(lines[h]);
  let units = [], aliases = [], extra = 0;
  const rows = [];
  for (const l of lines.slice(h + 1)) {
   if (!l.trim() || /^[#;]/.test(l.trim())) continue;
   const c = split(l);
   if (!rows.length && !isTime(c[0]) && !c.slice(1).some(isNum)) { if (extra === 0) units = c; else if (extra === 1) aliases = c; extra++; continue; }
   rows.push(c);
  }
  if (!rows.length) throw new Error("The log has a header but no data rows.");
  let ti = names.findIndex(n => /^(time ?stamp|time|zeit|seconds|sec|t)$/i.test(n));
  if (ti < 0) ti = names.findIndex(n => /time|stamp|seconds|zeit/i.test(n));
  if (ti < 0) throw new Error("No time column in this log.");
  let t = rows.map(r => tsec(r[ti]));
  // Milliseconds: no dyno log has 20 s between samples.
  const steps = t.slice(1).map((x, i) => x - t[i]).filter(x => x > 0);
  if (/\bms\b|milli/i.test(names[ti] + " " + (units[ti] || "")) || median(steps) > 20) t = t.map(x => x / 1000);
  const lower = names.map(n => n.toLowerCase());
  const pidCol = lower.findIndex(n => /^(pid|sensor|name|parameter|signal)$/.test(n)), valCol = lower.findIndex(n => n === "value");
  let cols;
  if (pidCol >= 0 && valCol >= 0) { // long format: time; PID; value; unit
   const by = new Map(), unitCol = lower.findIndex(n => /^units?$/.test(n));
   rows.forEach((r, i) => { const k = r[pidCol]; if (!by.has(k)) by.set(k, {t: [], v: [], unit: unitCol >= 0 ? r[unitCol] : ""}); const b = by.get(k); b.t.push(t[i]); b.v.push(+r[valCol]); });
   cols = [...by].map(([name, b]) => ({name, unit: b.unit, s: series(b.t, b.v)}));
  } else cols = names.map((name, j) => (j === ti ? null : {name, alias: aliases[j] || "", unit: units[j] || "", s: series(t, rows.map(r => (r[j] === undefined || r[j] === "" ? NaN : +r[j])))})).filter(Boolean);
  const me7 = cols.some(c => /^(nmot_w|nmot|wped_w|rl_w|vfzg_w|vfzg|pvdks_w|zwout|lamsoni_w)$/i.test(c.name));
  return me7 ? {kind: "kline", label: "ME7 K-line RAM log", cols} : {kind: "obd", label: "OBD2 PID log", cols};
 }

 const bits = (d, start, len) => { let v = 0; for (let i = 0; i < len; i++) { const b = start + i; if ((d[b >> 3] >> (b & 7)) & 1) v += 2 ** i; } return v; };
 const CAN_RES = [
  /^\s*\((\d+(?:\.\d+)?)\)\s+\S+\s+([0-9a-f]{3,8})#([0-9a-f]*)/i,                                  // candump -l
  /^\s*\((\d+(?:\.\d+)?)\)\s+\S+\s+([0-9a-f]{3,8})\s+\[\d+\]\s+((?:[0-9a-f]{2}\s*)*)$/i,            // candump -ta
  /^\s*(\d+\.\d+)\s+\d+\s+([0-9a-f]{1,8})x?\s+(?:Rx|Tx)\s+d\s+\d+\s+((?:[0-9a-f]{2}\s*)*)/i,         // Vector ASC
 ];
 const looksCan = lines => lines.slice(0, 300).filter(l => CAN_RES.some(re => re.test(l))).length >= 3
  || /^\s*"?(time|timestamp)"?\s*[,;]\s*"?(id|can ?id|identifier)"?\s*[,;]/i.test(lines.find(l => l.trim()) || "");
 /** A CAN capture: Motor_1 and Bremse_3 decoded, everything else skipped. */
 function readCan(lines) {
  const frames = [];
  let csv = null;
  for (const l of lines) {
   let m = null;
   for (const re of CAN_RES) if ((m = l.match(re))) break;
   if (m) { frames.push([+m[1], parseInt(m[2], 16), m[3].replace(/\s+/g, "")]); continue; }
   const c = l.split(/[,;]/).map(x => x.trim().replace(/^"|"$/g, ""));
   if (!csv && /^(time|timestamp)$/i.test(c[0])) { csv = {id: c.findIndex(x => /^(id|can ?id|identifier)$/i.test(x)), data: c.findIndex(x => /^data$/i.test(x)), d1: c.findIndex(x => /^d(ata)?[ _]?[01]$/i.test(x))}; continue; }
   if (csv && csv.id >= 0 && isTime(c[0])) {
    const hex = csv.data >= 0 ? c[csv.data].replace(/\s+/g, "") : csv.d1 >= 0 ? c.slice(csv.d1, csv.d1 + 8).join("") : "";
    frames.push([tsec(c[0]), parseInt(c[csv.id], 16), hex]);
   }
  }
  const S = () => ({t: [], v: []});
  const rpm = S(), pedal = S(), tq = S(), clutch = S(), wh = [S(), S(), S(), S()];
  for (const [t, id, hex] of frames) {
   const d = (hex.match(/../g) || []).map(x => parseInt(x, 16));
   if (id === PQ.rpm.id && d.length >= 6) {
    rpm.t.push(t); rpm.v.push(bits(d, PQ.rpm.start, PQ.rpm.len) * PQ.rpm.scale);
    pedal.t.push(t); pedal.v.push(bits(d, PQ.pedal.start, PQ.pedal.len) * PQ.pedal.scale);
    tq.t.push(t); tq.v.push(bits(d, PQ.tq.start, PQ.tq.len) * PQ.tq.scale);
    clutch.t.push(t); clutch.v.push(bits(d, PQ.clutch.start, PQ.clutch.len));
   } else if (id === PQ.wheels.id && d.length >= 8) PQ.wheels.starts.forEach((s, k) => { wh[k].t.push(t); wh[k].v.push(bits(d, s, PQ.wheels.len) * PQ.wheels.scale); });
  }
  if (rpm.t.length < 20) throw new Error("No engine rpm in this CAN capture (VW PQ Motor_1, 0x280).");
  if (wh[0].t.length < 20) throw new Error("No wheel speeds in this CAN capture (VW PQ Bremse_3, 0x4A0).");
  const ss = s => series(s.t, s.v);
  return {kind: "can", label: "CAN broadcast (VW PQ Motor_1, Bremse_3)", ch: {rpm: ss(rpm), pedal: ss(pedal), tq: ss(tq), clutch: ss(clutch), wheels: wh.map(ss)}};
 }

 /** Reads any log the dyno knows. Returns {kind: "kline"|"can"|"obd", label, ch, rate, channels}. */
 function readLog(text) {
  const lines = String(text).split(/\r?\n/);
  let run;
  if (looksCan(lines)) run = readCan(lines);
  else {
   const r = lines.slice(0, 12).some(l => /VCDS|Group A:/i.test(l)) ? readVcds(lines) : readCsv(lines);
   run = {kind: r.kind, label: r.label, ch: pickChannels(r.cols), channels: r.cols.map(c => c.name)};
  }
  const ch = run.ch;
  if (!ch.rpm || ch.rpm.t.length < 10) throw new Error("The log has no engine rpm, which the dyno needs (nmot_w, Engine Speed, or OBD PID 0x0C).");
  if (!ch.speed && !ch.wheels) throw new Error("The log has no road speed, which the dyno needs (vfzg_w, Vehicle Speed, or OBD PID 0x0D).");
  const r = ch.rpm.t, span = r[r.length - 1] - r[0];
  run.rate = span > 0 ? (r.length - 1) / span : 0;
  if (!run.channels) run.channels = Object.keys(ch);
  return run;
 }

 /* ---------- onto one time grid ---------- */
 function interp(s, ts, maxGap) {
  const out = new Array(ts.length).fill(NaN);
  if (!s || !s.t.length) return out;
  let j = 0;
  for (let i = 0; i < ts.length; i++) {
   const t = ts[i];
   while (j + 1 < s.t.length && s.t[j + 1] <= t) j++;
   const a = j, b = Math.min(j + 1, s.t.length - 1);
   if (t < s.t[a] - 1e-9) { if (s.t[a] - t <= maxGap / 2) out[i] = s.v[a]; continue; }
   if (b === a) { if (t - s.t[a] <= maxGap / 2) out[i] = s.v[a]; continue; }
   if (s.t[b] - s.t[a] > maxGap) continue;
   const f = Math.min(1, Math.max(0, (t - s.t[a]) / (s.t[b] - s.t[a])));
   out[i] = s.v[a] + (s.v[b] - s.v[a]) * f;
  }
  return out;
 }
 // The smallest step between speed values: 0.01 km/h on CAN, 1 km/h on OBD and VCDS.
 function resolution(s) {
  const u = [...new Set(s.v.slice(0, 5000).map(v => Math.round(v * 1e4) / 1e4))].sort((a, b) => a - b);
  let r = Infinity;
  for (let i = 1; i < u.length; i++) if (u[i] - u[i - 1] > 1e-6) r = Math.min(r, u[i] - u[i - 1]);
  return fin(r) ? r : 1;
 }
 function grid(run) {
  const ch = run.ch, hz = run.kind === "can" ? 50 : 25;
  const spd = ch.wheels ? ch.wheels[0] : ch.speed;
  const t0 = Math.max(ch.rpm.t[0], spd.t[0]), t1 = Math.min(ch.rpm.t[ch.rpm.t.length - 1], spd.t[spd.t.length - 1]);
  const n = Math.max(0, Math.floor((t1 - t0) * hz) + 1), ts = Array.from({length: n}, (_, k) => t0 + k / hz);
  const maxGap = Math.max(1, 6 / Math.max(run.rate, 0.5));
  const I = s => interp(s, ts, maxGap);
  const g = {t: ts, hz, rpm: I(ch.rpm)};
  if (ch.wheels) {
   const w = ch.wheels.map(I);
   g.v = ts.map((_, i) => (w[0][i] + w[1][i] + w[2][i] + w[3][i]) / 4);
   g.spread = ts.map((_, i) => Math.max(w[0][i], w[1][i], w[2][i], w[3][i]) - Math.min(w[0][i], w[1][i], w[2][i], w[3][i]));
   g.res = resolution(ch.wheels[0]);
  } else { g.v = I(ch.speed); g.spread = null; g.res = resolution(ch.speed); }
  // Coarse (1 km/h) or slow speed: the acceleration comes from rpm, which is finer.
  g.speedFrom = g.res < 0.1 && run.rate >= 15 ? "speed" : "rpm";
  // Full throttle: 85 % pedal, or less where the pedal signal never reads 100 (OBD pedal D tops out near 80 %).
  if (ch.pedal) { g.pedal = I(ch.pedal); g.wot = Math.max(50, Math.min(85, 0.9 * Math.max(...ch.pedal.v))); }
  else if (ch.throttle) { g.pedal = I(ch.throttle); g.wot = Math.max(60, 0.9 * Math.max(...ch.throttle.v)); }
  else g.pedal = null;
  g.clutch = ch.clutch ? I(ch.clutch) : null;
  g.x = {};
  for (const k of ["gear", "load", "boost", "boostTarget", "timing", "lambda", "lambdaTarget", "iat", "tq", "ambient"]) if (ch[k]) g.x[k] = I(ch[k]);
  if (ch.knock) { const ks = ch.knock.map(I); g.x.knock = ts.map((_, i) => Math.max(...ks.map(k => k[i]).filter(fin))); g.x.knock = g.x.knock.map(v => (fin(v) ? v : NaN)); }
  // Boost as bar above ambient: ME7 and VCDS log hPa or mbar absolute, OBD kPa.
  const amb = ch.ambient ? median(ch.ambient.v) : NaN, ambHpa = fin(amb) ? (amb < 200 ? amb * 10 : amb) : GENERIC.hpa;
  g.ambientHpa = fin(amb) ? ambHpa : null;
  for (const k of ["boost", "boostTarget"]) if (g.x[k]) { const kpa = median(ch[k].v) < 400; g.x[k] = g.x[k].map(v => ((kpa ? v * 10 : v) - ambHpa) / 1000); }
  g.window = Math.max(0.25, 3 / Math.max(run.rate, 0.5)); // seconds either side for the slope
  return g;
 }
 /** Least-squares slope of y over i-half..i+half, per second (Savitzky-Golay first derivative, linear). */
 function slope(y, i, half, hz) {
  const lo = Math.max(0, i - half), hi = Math.min(y.length - 1, i + half), c = (lo + hi) / 2;
  let num = 0, den = 0;
  for (let k = lo; k <= hi; k++) { if (!fin(y[k])) return NaN; num += (k - c) * y[k]; den += (k - c) ** 2; }
  return den ? (num / den) * hz : NaN;
 }

 /* ---------- estimates for what the person skipped ---------- */
 function findVehicle(vehicles, car) {
  if (!car || !vehicles) return null;
  if (typeof car === "string") return vehicles.find(v => v.id === car) || vehicles.find(v => norm(`${v.make}${v.model}${v.generation}`) === norm(car)) || null;
  const same = vehicles.filter(v => norm(v.make) === norm(car.make) && norm(v.model) === norm(car.model));
  return car.generation ? same.find(v => norm(v.generation) === norm(car.generation)) || null : same.length === 1 ? same[0] : null;
 }
 const basisText = b => (b === "EU" ? `EU kerb, ${EU_DRIVER_KG} kg driver taken off` : b === "DIN" ? "DIN kerb" : "kerb basis not given by the source");
 /** Kerb weight without driver, kg, and where it came from. A variant with the other drive is not used;
     a 4x4 with no listed variant takes the top of the range, anything else its middle. */
 function vehicleKerb(v, engine, body, awd) {
  const noDriver = (kg, basis) => (basis === "EU" ? kg - EU_DRIVER_KG : kg);
  let pe = (v.per_engine || []).filter(p => p.kerb_kg && engine && norm(p.engine) === norm(engine));
  if (body) { const b = pe.filter(p => !p.body || norm(p.body) === norm(body)); if (b.length) pe = b; }
  if (awd != null) pe = pe.filter(p => !p.drive || (p.drive === "awd") === !!awd);
  if (pe.length) { const p = pe[0]; return {kg: noDriver(p.kerb_kg, p.basis), basis: `${p.engine}${p.drive ? " " + p.drive : ""}: ${p.kerb_kg} kg (${basisText(p.basis)})`}; }
  const k = v.kerb_kg;
  if (k && k.min && k.max) {
   if (awd) return {kg: noDriver(k.max, k.basis), basis: `top of ${k.min}–${k.max} kg, as a 4x4 with no listed variant (${basisText(k.basis)})`};
   return {kg: noDriver((k.min + k.max) / 2, k.basis), basis: `middle of ${k.min}–${k.max} kg (${basisText(k.basis)})`};
  }
  return null;
 }
 function vehicleCda(v) {
  const cd = v.cd || (v.cd_range ? (v.cd_range[0] + v.cd_range[1]) / 2 : null);
  if (!cd) return null;
  if (v.frontal_area_m2) return {m2: cd * v.frontal_area_m2, basis: `Cd ${rd(cd, 3)} × published frontal area ${v.frontal_area_m2} m²`};
  if (v.width_mm && v.height_mm) { const a = (AREA_FILL * v.width_mm * v.height_mm) / 1e6; return {m2: cd * a, basis: `Cd ${rd(cd, 3)} × ${rd(a, 2)} m² (${AREA_FILL} × width ${v.width_mm} mm × height ${v.height_mm} mm)`}; }
  return null;
 }
 // Audi S and RS models, also in shared entries ("S5 / RS 5", "Q3 Sportback / RS Q3", "TTS / TT RS").
 const sportAudi = v => v.make === "Audi" && /(^|[\s/])(S\d|SQ\d|RS\s?\w|TTS)/.test(String(v.model));
 /** Median kerb (kg, no driver) or CdA of the sourced cars of one body type; at least five, sports and luxury makes left out. */
 function bodyMedian(vehicles, body, what) {
  const vals = [];
  for (const v of vehicles || []) {
   if (body && !(v.body || []).includes(body)) continue;
   if (MEDIAN_SKIP.includes(v.make) || sportAudi(v)) continue;
   const x = what === "kerb" ? vehicleKerb(v) : vehicleCda(v);
   if (x) vals.push(what === "kerb" ? x.kg : x.m2);
  }
  return vals.length >= MEDIAN_MIN ? {value: median(vals), n: vals.length} : null;
 }
 const carName = v => `${v.make} ${v.model} ${v.generation}`;
 /** Kerb weight and CdA the person didn't give, each with its basis and confidence. */
 function estimates(set, data) {
  const vs = (data && data.vehicles) || [], v = findVehicle(vs, set.car);
  const body = set.body || (v && v.body && v.body[0]) || "";
  const out = {vehicle: v ? carName(v) : null, vehicleId: v ? v.id : null, body: body || null, sources: v ? (v.sources || []).map(s => s.url || s).filter(Boolean) : []};
  const k = v && vehicleKerb(v, set.engine || "", body, !!set.awd);
  const bm = !k && body ? bodyMedian(vs, body, "kerb") : null;
  if (k) out.kerb = {kg: Math.round(k.kg), basis: `${out.vehicle}, ${k.basis}`, confidence: v.confidence || "low"};
  else if (bm) out.kerb = {kg: Math.round(bm.value), basis: `median of ${bm.n} sourced ${body} cars`, confidence: "low"};
  const c = v && vehicleCda(v), bc = !c && body ? bodyMedian(vs, body, "cda") : null;
  if (c) out.cda = {m2: rd(c.m2, 3), basis: `${out.vehicle}, ${c.basis}`, confidence: v.confidence || "low"};
  else if (bc) out.cda = {m2: rd(bc.value, 3), basis: `median of ${bc.n} sourced ${body} cars`, confidence: "low"};
  else out.cda = {m2: GENERIC.cda, basis: "generic value for a car", confidence: "low"};
  return out;
 }

 /* ---------- gearboxes ---------- */
 function gearboxOverall(gb, finalDrive) {
  const r = gb.ratios || [], per = gb.final_per_gear;
  if (finalDrive) return r.map(x => x * finalDrive);
  if (per && per.length >= r.length && per.every(fin)) return r.map((x, i) => x * per[i]);
  return fin(gb.final_drive) && gb.final_drive ? r.map(x => x * gb.final_drive) : null;
 }
 /** Known gearboxes whose overall ratios fit the learned ones within 5 % (gears not driven are skipped). */
 function matchGearboxes(learned, gearboxes, finalDrive, top = 5) {
  const out = [];
  for (const gb of gearboxes || []) {
   const ov = gearboxOverall(gb, finalDrive);
   if (!ov || !ov.length) continue;
   const worst = Math.max(...learned.map(x => Math.min(...ov.map(o => Math.abs(o - x) / o))));
   if (worst < 0.05) out.push({id: gb.id, code: gb.code, family: gb.family, make: gb.make, worstErrorPct: rd(worst * 100, 2), overall: ov.map(o => rd(o, 3)), usedIn: (gb.used_in || []).slice(0, 3), confidence: gb.confidence});
  }
  return out.sort((a, b) => a.worstErrorPct - b.worstErrorPct).slice(0, top);
 }
 /** rpm per km/h while driving in gear (no slip, clutch out), clustered into gears held for 3 s or more. */
 function learnRatios(g, C, gearboxes, set) {
  const ks = [], step = Math.max(1, Math.round(g.hz / 10)), minV = g.res >= 0.5 ? 30 : 12;
  for (let i = 0; i < g.t.length; i += step) {
   const v = g.v[i], r = g.rpm[i];
   if (!(v >= minV && r >= 900)) continue;
   if (g.clutch && g.clutch[i] > 0.5) continue;
   if (g.spread && g.spread[i] > Math.max(1.5, 0.04 * v)) continue;
   ks.push(r / v);
  }
  ks.sort((a, b) => a - b);
  const cl = [];
  for (const k of ks) { if (cl.length && k <= cl[cl.length - 1][cl[cl.length - 1].length - 1] * 1.015) cl[cl.length - 1].push(k); else cl.push([k]); }
  const per = step / g.hz, gears = cl.filter(c => c.length * per >= 3).sort((a, b) => median(b) - median(a)).map(c => {
   const k = median(c), o = {rpmPerKmh: rd(k, 2), seconds: rd(c.length * per, 1)};
   if (C) o.overall = rd((k * 3.6 * C) / 60 / (set.speed_factor || 1), 3);
   return o;
  });
  const res = {gears};
  if (C && set.tyre && gears.length) {
   res.matches = matchGearboxes(gears.map(x => x.overall), gearboxes, set.final_drive);
   const gb = set.gearbox && (gearboxes || []).find(x => x.id === set.gearbox);
   const ov = gb ? gearboxOverall(gb, set.final_drive) : res.matches.length ? res.matches[0].overall : null;
   if (ov) for (const x of gears) { const n = ov.reduce((b, o, i) => (Math.abs(o - x.overall) < Math.abs(ov[b] - x.overall) ? i : b), 0); if (Math.abs(ov[n] - x.overall) / ov[n] < 0.05) x.gear = n + 1; }
  }
  return res;
 }

 /* ---------- coast-down ---------- */
 /** Drag and rolling resistance from stretches rolling in neutral or with the clutch in:
     a = −Crr·g − (ρ·CdA / 2m)·v², by least squares over a against v². */
 function coastdown(g, m, rho) {
  const n = g.t.length, half = Math.max(1, Math.round(g.hz * Math.max(0.5, g.window))), thrOff = g.pedal ? Math.min(...g.pedal.filter(fin)) + 3 : 0;
  const h3 = Math.max(1, Math.round(g.hz * 0.3));
  const coasting = i => {
   const v = g.v[i], r = g.rpm[i];
   if (!(v >= 25) || !(slope(g.v, i, h3, g.hz) < 0.5)) return false; // rolling free never speeds up
   const idle = r < 1300 && v > 35, clutch = g.clutch && g.clutch[i] > 0.5, off = !g.pedal || g.pedal[i] <= thrOff;
   return off && (idle || clutch);
  };
  const pts = [], runs = [];
  for (let i = 0; i < n;) {
   if (!coasting(i)) { i++; continue; }
   let j = i;
   while (j < n && coasting(j)) j++;
   if ((j - i) / g.hz >= 5) {
    runs.push([Math.round(g.v[i]), Math.round(g.v[j - 1])]);
    for (let k = i + half; k < j - half; k += Math.max(1, Math.round(g.hz / 5))) {
     const a = slope(g.v, k, half, g.hz) / 3.6, v = g.v[k] / 3.6;
     if (fin(a)) pts.push([v * v, a]);
    }
   }
   i = j;
  }
  if (pts.length < 20) return {error: "No coast-down in this log. From about 120 km/h, shift to neutral (or hold the clutch in) and let the car roll to 30 km/h without braking, on a flat road, once each way.", runs};
  const xs = pts.map(p => p[0]);
  if (Math.max(...xs) - Math.min(...xs) < (40 / 3.6) ** 2) return {error: "The coast-down covers too small a speed range: start faster or roll longer.", runs};
  const mx = xs.reduce((s, x) => s + x, 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); }
  const b1 = sxy / sxx, b0 = my - b1 * mx, mEff = m * 1.02; // wheels and shafts still turn in neutral
  const cda = (-b1 * 2 * mEff) / rho, crr = -b0 / G;
  const res = {cda: rd(cda, 3), crr: rd(crr, 4), runs, points: pts.length, warnings: []};
  if (!(cda >= 0.35 && cda <= 1.4)) res.warnings.push(`CdA ${rd(cda, 2)} m² is outside what cars have (0.35–1.4): wind, a slope or braking?`);
  if (!(crr >= 0.004 && crr <= 0.03)) res.warnings.push(`Crr ${rd(crr, 4)} is outside what tyres have (0.004–0.03): a slope or wind?`);
  if (runs.length < 2) res.warnings.push("Only one coast-down: do one each way on the same road so slope and wind cancel out.");
  res.usable = cda >= 0.35 && cda <= 1.4 && crr >= 0.004 && crr <= 0.03;
  return res;
 }

 /* ---------- pulls ---------- */
 /** Full throttle in one gear, rpm climbing, at least 2 s and 1200 rpm. */
 function findPulls(g) {
  const n = g.t.length, out = [], h3 = Math.max(1, Math.round(g.hz * 0.3));
  const tol = v => (g.res >= 0.5 ? Math.max(0.03, 1.5 / v) : 0.03);
  const wot = k => (g.pedal ? g.pedal[k] >= g.wot : slope(g.rpm, k, h3, g.hz) > 300);
  for (let i = 0; i < n;) {
   if (!(wot(i) && g.v[i] > 8 && fin(g.rpm[i]))) { i++; continue; }
   const k0 = g.rpm[i] / g.v[i];
   let j = i;
   while (j < n && wot(j) && g.v[j] > 8 && fin(g.rpm[j]) && Math.abs(g.rpm[j] / g.v[j] - k0) / k0 < tol(g.v[j])) j++;
   // The end at the limiter, where rpm stops climbing, is not part of the pull.
   while (j - 1 > i && slope(g.rpm, j - 1, h3, g.hz) < 100) j--;
   if ((j - i) / g.hz >= 2 && g.rpm[j - 1] - g.rpm[i] >= 1200) out.push([i, j]);
   i = Math.max(j, i + 1);
  }
  return out;
 }
 const EXTRAS = ["load", "boost", "boostTarget", "timing", "knock", "lambda", "lambdaTarget", "iat", "gear", "tq"];
 function pull(g, i, j, P) {
  const ks = [];
  for (let x = i; x < j; x++) if (g.v[x] > 5) ks.push(g.rpm[x] / g.v[x]);
  const k = median(ks), ov = (k * 3.6 * P.C) / 60 / P.sf;
  const lam = 1.04 + 0.0025 * ov * ov; // rotating parts (wheels, shafts, flywheel) act as extra mass, more in low gears
  const vel = g.speedFrom === "rpm" ? g.rpm.map(r => r / k) : g.v;
  const half = Math.max(1, Math.round(g.window * g.hz)), bins = new Map(), pw = new Map();
  let slipping = 0, used = 0;
  for (let x = i + half; x < j - half; x++) {
   const v = g.v[x], vm = (vel[x] * P.sf) / 3.6;
   if (g.spread ? g.spread[x] > Math.max(2, 0.05 * v) : Math.abs(g.rpm[x] / v - k) / k > (g.res >= 0.5 ? Math.max(0.04, 2 / v) : 0.04)) { slipping++; continue; }
   const a = (slope(vel, x, half, g.hz) * P.sf) / 3.6;
   if (!fin(a) || !fin(vm)) continue;
   const f = P.m * lam * a + 0.5 * P.rho * P.cda * vm * vm + P.crr * P.m * G;
   const b = Math.round(g.rpm[x] / 100) * 100;
   if (!bins.has(b)) bins.set(b, []);
   bins.get(b).push(x);
   used++;
   pw.set(x, f * vm * P.corr);
  }
  const curve = [...bins.keys()].sort((a, b) => a - b).map(b => {
   const xs = bins.get(b), p = median(xs.map(x => pw.get(x))), w = (b * 2 * Math.PI) / 60;
   const row = {rpm: b, wheelKw: rd(p / 1000), wheelPs: rd(p / PS_W), wheelNm: rd(p / w), crankPsEst: rd(p / (1 - P.loss) / PS_W), crankNmEst: rd(p / (1 - P.loss) / w)};
   for (const e of EXTRAS) if (g.x[e]) { const m = median(xs.map(x => g.x[e][x])); if (fin(m)) row[e] = e === "knock" ? rd(Math.max(...xs.map(x => g.x[e][x]).filter(fin)), 1) : rd(m, e === "boost" || e === "boostTarget" || e.startsWith("lambda") ? 3 : 1); }
   return row;
  });
  const peakP = curve.reduce((b, r) => (!b || r.wheelPs > b.wheelPs ? r : b), null), peakT = curve.reduce((b, r) => (!b || r.wheelNm > b.wheelNm ? r : b), null);
  const gearLogged = g.x.gear ? median(g.x.gear.slice(i, j)) : NaN;
  return {
   startS: rd(g.t[i] - g.t[0]), seconds: rd((j - i) / g.hz), rpmFrom: Math.round(g.rpm[i]), rpmTo: Math.round(g.rpm[j - 1]),
   kmhFrom: Math.round(g.v[i] * P.sf), kmhTo: Math.round(g.v[j - 1] * P.sf), rpmPerKmh: rd(k, 2), overallRatio: rd(ov, 3), massFactor: rd(lam, 3),
   gear: fin(gearLogged) ? Math.round(gearLogged) : P.gearOf ? P.gearOf(ov) : null,
   peakWheelPs: peakP && peakP.wheelPs, peakWheelKw: peakP && peakP.wheelKw, peakPowerRpm: peakP && peakP.rpm,
   peakWheelNm: peakT && peakT.wheelNm, peakTorqueRpm: peakT && peakT.rpm,
   peakCrankPsEst: peakP && peakP.crankPsEst, peakCrankNmEst: peakT && peakT.crankNmEst,
   slippingPct: Math.round((100 * slipping) / Math.max(1, slipping + used)), curve,
  };
 }

 /* ---------- the whole analysis ---------- */
 /** settings: car (vehicles.json id, or {make, model, generation}), engine, body, awd, mass_kg (kerb), load_kg,
     tyre, gearbox (gearboxes.json id), final_drive, drivetrain_loss, cda, crr, ambient_c, pressure_hpa,
     speed_factor (real / logged speed), correction ("none" or "din70020"), coastdown (false to ignore one in the log).
     data: {vehicles, gearboxes}. */
 function analyse(run, settings, data) {
  const set = {...(settings || {})}, g = grid(run), notes = [], used = [];
  const est = estimates(set, data);
  const val = (what, value, unit, basis, estimated, confidence) => { used.push({what, value, unit, basis, estimated, confidence: confidence || null}); return value; };
  // Mass: set, else the car's sourced kerb weight, else its body type's median. No generic mass: it moves power one for one.
  const kerb = set.mass_kg ? val("kerb", +set.mass_kg, "kg", "set", false) : est.kerb ? val("kerb", est.kerb.kg, "kg", est.kerb.basis, true, est.kerb.confidence) : null;
  const load = set.load_kg != null && set.load_kg !== "" ? val("load", +set.load_kg, "kg", "set", false) : val("load", GENERIC.load, "kg", "default: driver and fuel above the kerb weight", true, "low");
  const temp = set.ambient_c != null && set.ambient_c !== "" ? val("ambient", +set.ambient_c, "°C", "set", false) : val("ambient", GENERIC.temp, "°C", "standard day (not in the log)", true, "low");
  const hpa = set.pressure_hpa ? val("pressure", +set.pressure_hpa, "hPa", "set", false) : g.ambientHpa ? val("pressure", rd(g.ambientHpa, 0), "hPa", "ambient pressure from the log", false) : val("pressure", GENERIC.hpa, "hPa", "standard sea-level pressure", true, "low");
  const rho = airDensity(temp, hpa);
  const tyreSet = !!(set.tyre && tyreCircumference(set.tyre));
  const C = tyreSet ? tyreCircumference(set.tyre) : tyreCircumference(GENERIC.tyre);
  val("tyre", tyreSet ? set.tyre : GENERIC.tyre, "", tyreSet ? "set" : "generic size: used only for the overall ratio in the rotating-mass term and for gears", !tyreSet, tyreSet ? null : "low");
  const loss = set.drivetrain_loss != null && set.drivetrain_loss !== "" ? val("drivetrainLoss", +set.drivetrain_loss, "", "set", false)
   : val("drivetrainLoss", set.awd ? LOSS.awd : LOSS.other, "", `typical for ${set.awd ? "a 4x4" : "front or rear drive"}; crank figures are estimates`, true, "low");
  const out = {source: {kind: run.kind, label: run.label, rate: rd(run.rate, 1), speedFrom: g.speedFrom, speedResolutionKmh: rd(g.res, 3), channels: run.channels}, vehicle: est.vehicle, vehicleSources: est.sources, used, notes, pulls: []};
  if (!kerb) {
   out.error = "No kerb weight: give the car's kerb weight, or pick the car (or at least its body type) so it can be estimated.";
   return out;
  }
  const m = kerb + load;
  // Drag: set, else a coast-down in this log, else the car's Cd and frontal area, its body type, or a generic value.
  const cd = set.coastdown === false ? null : coastdown(g, m, rho);
  out.coastdown = cd;
  let cda, crr;
  if (set.cda) cda = val("cda", +set.cda, "m²", "set", false);
  else if (cd && !cd.error && cd.usable) cda = val("cda", cd.cda, "m²", `coast-down in this log (${cd.runs.length} run${cd.runs.length > 1 ? "s" : ""})`, false);
  else cda = val("cda", est.cda.m2, "m²", est.cda.basis, true, est.cda.confidence);
  if (set.crr) crr = val("crr", +set.crr, "", "set", false);
  else if (cd && !cd.error && cd.usable) crr = val("crr", cd.crr, "", "coast-down in this log", false);
  else crr = val("crr", GENERIC.crr, "", "generic value for road tyres", true, "low");
  const corr = set.correction === "din70020" ? din70020(temp, hpa) : 1;
  if (corr !== 1) notes.push(`Power corrected to DIN 70020 (1013 hPa, 20 °C): ×${rd(corr, 3)}.`);
  const gb = set.gearbox && data && (data.gearboxes || []).find(x => x.id === set.gearbox);
  const gbOv = gb ? gearboxOverall(gb, set.final_drive) : null;
  const P = {m, cda, crr, rho, corr, loss, C, sf: +set.speed_factor || 1,
   gearOf: gbOv && tyreSet ? ov => { const n = gbOv.reduce((b, o, i) => (Math.abs(o - ov) < Math.abs(gbOv[b] - ov) ? i : b), 0); return Math.abs(gbOv[n] - ov) / gbOv[n] < 0.05 ? n + 1 : null; } : null};
  out.gears = learnRatios(g, tyreSet ? C : null, data && data.gearboxes, set);
  out.pulls = findPulls(g).map(([i, j]) => pull(g, i, j, P)).filter(p => p.curve.length >= 5);
  out.best = out.pulls.length ? out.pulls.reduce((b, p, i, a) => (p.rpmTo - p.rpmFrom > a[b].rpmTo - a[b].rpmFrom ? i : b), 0) : -1;
  // What to trust: estimates first, then resolution.
  for (const u of used) if (u.estimated && ["kerb", "cda", "crr"].includes(u.what)) notes.push(`${u.what === "kerb" ? "Kerb weight" : u.what === "cda" ? "CdA" : "Crr"} is estimated: ${u.value}${u.unit ? " " + u.unit : ""}, ${u.basis} (confidence ${u.confidence}).`);
  if (used.find(u => u.what === "kerb" && u.estimated)) notes.push("Wheel power scales with the mass: set the real kerb weight if you know it.");
  if (g.speedFrom === "rpm") notes.push(`Speed in this log is ${g.res >= 0.5 ? `in ${rd(g.res, 2)} km/h steps` : "slow"} (${rd(run.rate, 1)} samples a second), so acceleration comes from rpm, scaled by each pull's rpm per km/h.`);
  if (run.kind === "obd") notes.push("OBD2 logs are low-resolution: trust the shape of the curve more than its peak.");
  if (!run.ch.wheels) notes.push("One speed signal only: wheelspin shows as rpm per km/h jumping; those samples are dropped.");
  notes.push(`Crank figures are estimates: wheel power plus ${Math.round(loss * 100)} % drivetrain loss.`);
  if (!out.pulls.length) out.error = "No pull found: full throttle in one gear (3rd is best) from about 2000 rpm to near the limiter, on a flat road, for at least 2 seconds.";
  else for (const p of out.pulls) if (p.slippingPct > 10) notes.push(`Pull at ${p.startS} s: ${p.slippingPct} % of samples dropped for wheelspin or clutch slip.`);
  return out;
 }
 /** Before/after: the best pull of each, bin by bin. Warns when the two used different settings. */
 function compare(a, b, labels) {
  const pa = a.pulls[a.best], pb = b.pulls[b.best];
  if (!pa || !pb) return {error: `No pull in the ${!pa ? "first" : "second"} log to compare.`};
  const [la, lb] = labels || ["before", "after"], byB = new Map(pb.curve.map(r => [r.rpm, r]));
  const rows = pa.curve.filter(r => byB.has(r.rpm)).map(r => {
   const s = byB.get(r.rpm);
   return {rpm: r.rpm, [la + "Ps"]: r.wheelPs, [lb + "Ps"]: s.wheelPs, deltaPs: rd(s.wheelPs - r.wheelPs), deltaPct: rd((100 * (s.wheelPs - r.wheelPs)) / r.wheelPs), [la + "Nm"]: r.wheelNm, [lb + "Nm"]: s.wheelNm, deltaNm: rd(s.wheelNm - r.wheelNm)};
  });
  const warnings = [];
  for (const w of ["kerb", "load", "cda", "crr", "pressure", "ambient", "tyre", "drivetrainLoss"]) {
   const x = a.used.find(u => u.what === w), y = b.used.find(u => u.what === w);
   // Small differences (a log with its own ambient pressure against the standard 1013.25 hPa) don't count.
   const differ = x && y && (typeof x.value === "number" && typeof y.value === "number" ? Math.abs(x.value - y.value) > (w === "ambient" ? 1 : 0.01 * Math.max(Math.abs(x.value), Math.abs(y.value))) : x.value !== y.value);
   if (differ) warnings.push(`${w} differs (${x.value} vs ${y.value}${x.unit ? " " + x.unit : ""}): part of the difference comes from that, not the map.`);
  }
  if (pa.gear !== pb.gear || Math.abs(pa.rpmPerKmh - pb.rpmPerKmh) / pa.rpmPerKmh > 0.03) warnings.push("The pulls were in different gears: compare pulls in the same gear.");
  if (!rows.length) warnings.push("The two pulls cover no common rpm.");
  const peak = {[la + "Ps"]: pa.peakWheelPs, [lb + "Ps"]: pb.peakWheelPs, deltaPs: rd(pb.peakWheelPs - pa.peakWheelPs), deltaPct: rd((100 * (pb.peakWheelPs - pa.peakWheelPs)) / pa.peakWheelPs),
   [la + "Nm"]: pa.peakWheelNm, [lb + "Nm"]: pb.peakWheelNm, deltaNm: rd(pb.peakWheelNm - pa.peakWheelNm), deltaNmPct: rd((100 * (pb.peakWheelNm - pa.peakWheelNm)) / pa.peakWheelNm)};
  return {labels: [la, lb], peak, rows, warnings};
 }
 /** Cars for a picker: id and plain name. */
 const cars = data => ((data && data.vehicles) || []).map(v => ({id: v.id, name: carName(v), engines: (v.per_engine || []).map(p => p.engine).filter((e, i, a) => a.indexOf(e) === i), body: v.body || []}));
 return {readLog, analyse, compare, estimates, cars, findVehicle, vehicleKerb, vehicleCda, bodyMedian, gearboxOverall, matchGearboxes, coastdown, findPulls, grid,
  tyreCircumference, airDensity, din70020, GENERIC, LOSS, AREA_FILL, EU_DRIVER_KG, PQ};
})();
if (typeof module === "object" && module.exports) module.exports = DYNO;
