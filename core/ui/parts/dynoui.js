/* ---------- Log: virtual dyno (the maths are in dyno.js, shared with the command line) ---------- */
const DY_KEY = "@@ID@@-dyno";
const dy = {a: null, b: null, set: (() => { try { return JSON.parse(localStorage.getItem(DY_KEY) || "{}"); } catch (e) { return {}; } })(), hov: -1, geo: null};
const DY_CARS = DYNO.cars(DYNO_DATA), DY_BY_NAME = new Map(DY_CARS.map(c => [c.name.toLowerCase(), c]));
$("#dyCars").innerHTML = DY_CARS.map(c => `<option value="${esc(c.name)}"></option>`).join("");
const DY_FIELDS = {dyMass: "mass_kg", dyLoad: "load_kg", dyTyre: "tyre", dyCda: "cda", dyCrr: "crr", dyTemp: "ambient_c", dyHpa: "pressure_hpa"};
function dyCar() { return DY_BY_NAME.get($("#dyCar").value.trim().toLowerCase()) || null; }
function dyEngines() {
 const c = dyCar(), cur = dy.set.engine || "";
 $("#dyEng").innerHTML = `<option value="">Not listed or not sure</option>` + (c ? c.engines : []).map(e => `<option${e === cur ? " selected" : ""}>${esc(e)}</option>`).join("");
}
function dyLoadForm() {
 const s = dy.set, c = DY_CARS.find(x => x.id === s.car);
 $("#dyCar").value = c ? c.name : "";
 dyEngines();
 $("#dyBody").value = s.body || ""; $("#dyAwd").checked = !!s.awd; $("#dyDin").checked = s.correction === "din70020";
 for (const [id, k] of Object.entries(DY_FIELDS)) $("#" + id).value = s[k] ?? "";
 dySummary();
}
function dyReadForm() {
 const c = dyCar(), s = {car: c ? c.id : "", engine: $("#dyEng").value, body: $("#dyBody").value, awd: $("#dyAwd").checked, correction: $("#dyDin").checked ? "din70020" : "none"};
 for (const [id, k] of Object.entries(DY_FIELDS)) { const v = $("#" + id).value.trim().replace(",", "."); if (v) s[k] = k === "tyre" ? v : +v; }
 dy.set = s;
 try { localStorage.setItem(DY_KEY, JSON.stringify(s)); } catch (e) { /* private mode: fine for this session */ }
 dySummary();
}
function dySummary() {
 const c = DY_CARS.find(x => x.id === dy.set.car);
 $("#dyCarSum").textContent = c ? `· ${c.name}${dy.set.engine ? " " + dy.set.engine : ""}${dy.set.awd ? ", 4x4" : ""}` : dy.set.mass_kg ? `· ${dy.set.mass_kg} kg` : "· not set: pick the car or give its kerb weight";
}
$("#dyCarBox").addEventListener("change", e => { if (e.target.id === "dyCar") dy.set.engine = ""; dyReadForm(); if (e.target.id === "dyCar") dyEngines(); dyRerun(); });
dyLoadForm();

/** The open log as text: the file as opened, or a live or followed log written out as ME7Logger CSV. */
function dyLogText(L) {
 if (L.text) return L.text;
 const keys = L.keys || ["TIME", ...L.names];
 const n = L.total || L.rows, out = [keys.join(", ")];
 for (let r = 0; r < n; r++) out.push(keys.map(k => { const v = (L.cols[k] || [])[r]; return Number.isFinite(v) ? v : ""; }).join(", "));
 return out.join("\n");
}
function dyAnalyse(text, name) {
 const r = DYNO.analyse(DYNO.readLog(text), dy.set, DYNO_DATA);
 r.name = name; r.text = text;
 return r;
}
function dyRun(which, text, name) {
 try {
  const r = dyAnalyse(text, name);
  if (which === "b") dy.b = r; else { dy.a = r; dy.b = null; }
  if (r.error) snack(r.error, "bad");
 } catch (e) { snack("The dyno couldn't read that log: " + (e.message || e), "bad"); }
 dyRender();
}
function dyRerun() {
 try { if (dy.a) dy.a = dyAnalyse(dy.a.text, dy.a.name); if (dy.b) dy.b = dyAnalyse(dy.b.text, dy.b.name); } catch (e) { snack(e.message || String(e), "bad"); }
 dyRender();
}
$("#dyRun").addEventListener("click", () => { if (!st.log) { snack("Open a log first, or open a pull log here.", "bad"); return; } dyRun("a", dyLogText(st.log), st.log.name); });
$("#dyOpen").addEventListener("click", () => { dy.pick = "a"; $("#fDyno").click(); });
$("#dyCmp").addEventListener("click", () => { if (!dy.a) { snack("Run the dyno on the first log, then compare.", "bad"); return; } dy.pick = "b"; $("#fDyno").click(); });
$("#dyClr").addEventListener("click", () => { dy.b = null; dyRender(); });
$("#fDyno").addEventListener("change", async e => { const f = e.target.files[0]; e.target.value = ""; if (f) dyRun(dy.pick, await f.text(), f.name); });

/* ---------- the result ---------- */
const dyBest = r => (r && r.pulls[r.best]) || null;
const dyF = (v, d = 1) => (v == null || !Number.isFinite(+v) ? "–" : (+v).toFixed(d));
function dyRender() {
 const a = dy.a, b = dy.b, pa = dyBest(a), pb = dyBest(b);
 $("#dyClr").hidden = !b;
 $("#dyBox").hidden = !pa;
 dy.hov = -1; $("#dyTip").hidden = true;
 if (a && !pa && !a.used.some(u => u.what === "kerb")) $("#dyCarBox").open = true; // it needs the car or its weight
 let top = "", h = "";
 if (a) {
  const head = (r, p, lab) => `<div class="dyhead"><h3>${lab ? esc(lab) + ": " : ""}${esc(r.name)}</h3><p class="muted">${esc(r.source.label)}, ${dyF(r.source.rate)} samples a second${r.vehicle ? ` · ${esc(r.vehicle)}` : ""}</p>`
   + (p ? `<p class="dypeak"><b>${dyF(p.peakWheelPs)}</b> PS at the wheels at ${p.peakPowerRpm} rpm · <b>${dyF(p.peakWheelNm)}</b> Nm at ${p.peakTorqueRpm} rpm</p>
      <p class="muted">About ${dyF(p.peakCrankPsEst, 0)} PS and ${dyF(p.peakCrankNmEst, 0)} Nm at the crank (estimate). Pull at ${p.startS} s${p.gear ? `, gear ${p.gear}` : ""}, ${p.rpmFrom}–${p.rpmTo} rpm, ${p.kmhFrom}–${p.kmhTo} km/h${r.pulls.length > 1 ? `; ${r.pulls.length} pulls in this log, the widest shown` : ""}.</p>` : `<p class="soon"><span class="ms" aria-hidden="true">info</span>${esc(r.error || "No pull in this log.")}</p>`) + `</div>`;
  top += `<div class="dyheads">${head(a, pa, b ? "Before" : "")}${b ? head(b, pb, "After") : ""}</div>`;
  if (pa && pb) {
   const c = DYNO.compare(a, b);
   if (c.error) top += `<p class="soon">${esc(c.error)}</p>`;
   else {
    const sg = v => (v > 0 ? "+" : "") + dyF(v);
    top += `<p class="dypeak">After − before: <b>${sg(c.peak.deltaPs)} PS</b> (${sg(c.peak.deltaPct)} %) peak power, <b>${sg(c.peak.deltaNm)} Nm</b> (${sg(c.peak.deltaNmPct)} %) peak torque</p>`
     + c.warnings.map(w => `<p class="soon"><span class="ms" aria-hidden="true">warning</span>${esc(w)}</p>`).join("");
    h += dyTable(["rpm", "before PS", "after PS", "Δ PS", "Δ %", "before Nm", "after Nm", "Δ Nm"], c.rows.map(x => [x.rpm, dyF(x.beforePs), dyF(x.afterPs), sg(x.deltaPs), sg(x.deltaPct), dyF(x.beforeNm), dyF(x.afterNm), sg(x.deltaNm)]), "Before and after, per 100 rpm");
   }
  } else if (pa) {
   const ex = [["load", "load %", 0], ["boost", "boost bar", 2], ["boostTarget", "target bar", 2], ["timing", "timing °", 1], ["knock", "knock °", 1], ["lambda", "lambda", 3], ["lambdaTarget", "λ target", 3], ["iat", "intake °C", 0]].filter(([k]) => pa.curve.some(r => k in r));
   h += dyTable(["rpm", "wheel PS", "wheel kW", "wheel Nm", "crank PS*", "crank Nm*", ...ex.map(x => x[1])],
    pa.curve.map(r => [r.rpm, dyF(r.wheelPs), dyF(r.wheelKw), dyF(r.wheelNm), dyF(r.crankPsEst, 0), dyF(r.crankNmEst, 0), ...ex.map(([k, , d]) => dyF(r[k], d))]), "The curve, per 100 rpm (* estimate)");
  }
  // What the numbers rest on: every value, estimated or not, with its basis.
  const used = r => r.used.map(u => `<li>${u.estimated ? '<span class="dyest">estimated</span> ' : ""}<b>${esc(dyName(u.what))}</b> ${esc(String(u.value))}${u.unit ? " " + esc(u.unit) : ""}: ${esc(u.basis)}${u.confidence ? ` (confidence ${esc(u.confidence)})` : ""}</li>`).join("");
  h += `<details class="dyused"${a.used.some(u => u.estimated && ["kerb", "cda"].includes(u.what)) ? " open" : ""}><summary>What these numbers rest on</summary><ul>${used(a)}</ul>`
   + (a.vehicleSources.length ? `<p class="muted">Sources for ${esc(a.vehicle)}: ${a.vehicleSources.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, "").split("/")[0])}</a>`).join(", ")}</p>` : "")
   + (a.coastdown && !a.coastdown.error ? `<p class="muted">Coast-down: CdA ${a.coastdown.cda} m², Crr ${a.coastdown.crr}, ${a.coastdown.runs.length} run(s). ${esc(a.coastdown.warnings.join(" "))}</p>` : "")
   + (a.gears && a.gears.matches && a.gears.matches.length ? `<p class="muted">Gearboxes that fit the ratios in this log: ${a.gears.matches.map(m => `${esc(m.code)} (${esc(m.family || m.make)}, ${m.worstErrorPct} %)`).join(", ")}.</p>` : "")
   + `<ul class="muted">${a.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>`
   + (b ? `<p class="muted"><b>After log:</b></p><ul>${used(b)}</ul>` : "") + `</details>`;
 }
 $("#dyHead").innerHTML = top;
 $("#dyOut").innerHTML = h;
 dyDraw();
}
const dyName = w => ({kerb: "Kerb weight", load: "Driver and fuel", ambient: "Air temperature", pressure: "Air pressure", tyre: "Tyre", drivetrainLoss: "Drivetrain loss", cda: "CdA", crr: "Crr"}[w] || w);
function dyTable(head, rows, cap) {
 return `<div class="dytable"><table><caption>${esc(cap)}</caption><thead><tr>${head.map(x => `<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(x => `<td>${esc(String(x))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

/* ---------- the chart: one panel per measure, all against rpm (never two scales on one panel) ---------- */
function dyPanels() {
 const pa = dyBest(dy.a), pb = dyBest(dy.b);
 if (!pa) return [];
 const s = (p, k) => p.curve.filter(r => r[k] != null).map(r => [r.rpm, r[k]]);
 const two = (k, lab, u, d, span) => (pb ? {lab, u, d, span, named: true, ser: [["after", s(pb, k)], ["before", s(pa, k)]]} : null);
 const out = pb
  ? [two("wheelPs", "Wheel power", "PS", 0, 20), two("wheelNm", "Wheel torque, at engine rpm", "Nm", 0, 20), two("boost", "Boost", "bar", 2, 0.4), two("timing", "Ignition timing", "°", 1, 5), two("lambda", "Lambda", "λ", 2, 0.1)]
  : [{lab: "Wheel power", u: "PS", d: 0, span: 20, ser: [["wheel", s(pa, "wheelPs")], ["crank, estimate", s(pa, "crankPsEst")]]},
     {lab: "Wheel torque, at engine rpm", u: "Nm", d: 0, span: 20, ser: [["wheel", s(pa, "wheelNm")], ["crank, estimate", s(pa, "crankNmEst")]]},
     {lab: "Boost", u: "bar", d: 2, span: 0.4, ser: [["actual", s(pa, "boost")], ["target", s(pa, "boostTarget")]]},
     {lab: "Ignition timing", u: "°", d: 1, span: 5, ser: [["timing", s(pa, "timing")], ["knock retard", s(pa, "knock")]]},
     {lab: "Lambda", u: "λ", d: 2, span: 0.1, ser: [["actual", s(pa, "lambda")], ["target", s(pa, "lambdaTarget")]]},
     {lab: "Engine load", u: "%", d: 0, span: 20, ser: [["load", s(pa, "load")]]}];
 return out.filter(Boolean).map(p => ({...p, ser: p.ser.filter(x => x[1].length)})).filter(p => p.ser.length);
}
const dyRgb = v => `rgb(${col(v).join(",")})`;
function dyDraw() {
 const cv = $("#dyChart"), box = $("#dyBox"), panels = dyPanels();
 if (!panels.length || box.hidden) { dy.geo = null; return; }
 const all = panels.flatMap(p => p.ser.flatMap(x => x[1].map(q => q[0])));
 const r0 = Math.floor(Math.min(...all) / 500) * 500, r1 = Math.ceil(Math.max(...all) / 500) * 500;
 const dpr = devicePixelRatio || 1, W = box.clientWidth || 600, PH = 120, HD = 26, GAP = 12, LM = 52, RM = 12, AX = 24;
 const big = 2; // power and torque panels are taller
 const hOf = i => (i < big ? PH * 1.6 : PH * 0.8);
 const tops = []; let y = 0;
 panels.forEach((p, i) => { tops.push(y); y += HD + hOf(i) + GAP; });
 const H = y + AX;
 cv.style.height = H + "px";
 if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
 const g = cv.getContext("2d");
 g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
 const ink = dyRgb("--ink"), ink2 = dyRgb("--ink2"), line = dyRgb("--line"), pri = dyRgb("--pri");
 const PW = W - LM - RM, X = r => LM + ((r - r0) / (r1 - r0)) * PW;
 dy.geo = {r0, r1, LM, PW, panels, tops, HD, hOf, H};
 panels.forEach((p, pi) => {
  const top = tops[pi], py = top + HD, ph = hOf(pi);
  let lo = Infinity, hi = -Infinity;
  for (const [, pts] of p.ser) for (const [, v] of pts) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < p.span) { const m = (hi + lo) / 2; lo = m - p.span / 2; hi = m + p.span / 2; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  if (p.u === "PS" || p.u === "Nm") lo = Math.max(0, lo);
  const Y = v => py + ph - ((v - lo) / (hi - lo)) * ph;
  p.Y = Y;
  g.fillStyle = ink; g.textBaseline = "middle"; g.textAlign = "left";
  g.font = '800 italic 14px "Titillium Web", system-ui, sans-serif';
  const title = `${p.lab} (${p.u})`;
  g.fillText(title, LM, top + HD / 2);
  let lx = LM + g.measureText(title).width + 18;
  g.font = '500 12px "Roboto Flex", system-ui, sans-serif';
  // Before/after panels always say which log a line is, also when only one of the logs has it.
  if (p.ser.length > 1 || p.named) p.ser.forEach(([nm], si) => {
   si = p.named ? (nm === "after" ? 0 : 1) : si;
   g.strokeStyle = si ? ink2 : pri; g.lineWidth = 2; g.setLineDash(si ? [5, 4] : []);
   g.beginPath(); g.moveTo(lx, top + HD / 2); g.lineTo(lx + 18, top + HD / 2); g.stroke(); g.setLineDash([]);
   g.fillStyle = ink2; g.fillText(nm, lx + 24, top + HD / 2);
   lx += 24 + g.measureText(nm).width + 16;
  });
  g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = ink2; g.textAlign = "right";
  const raw = (hi - lo) / (pi < big ? 5 : 3), mag = 10 ** Math.floor(Math.log10(raw)), stp = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw);
  const dec = Math.max(0, -Math.floor(Math.log10(stp) + 1e-9) + (stp / mag === 2.5 ? 1 : 0));
  for (let v = Math.ceil(lo / stp) * stp; v <= hi + 1e-9; v += stp) { const yy = Math.round(Y(v)) + 0.5; g.beginPath(); g.moveTo(LM, yy); g.lineTo(LM + PW, yy); g.stroke(); g.fillText(fx(v, dec), LM - 6, yy); }
  // Second series first, so the main one draws on top.
  [...p.ser.keys()].reverse().forEach(k => {
   const pts = p.ser[k][1], si = p.named ? (p.ser[k][0] === "after" ? 0 : 1) : k;
   g.strokeStyle = si ? ink2 : pri; g.lineWidth = 2; g.lineJoin = "round"; g.setLineDash(si ? [5, 4] : []);
   g.beginPath(); pts.forEach(([r, v], k) => (k ? g.lineTo(X(r), Y(v)) : g.moveTo(X(r), Y(v)))); g.stroke(); g.setLineDash([]);
  });
 });
 // rpm axis
 g.fillStyle = ink2; g.textAlign = "center"; g.textBaseline = "top"; g.font = '500 12px "Roboto Flex", system-ui, sans-serif';
 for (let r = r0; r <= r1; r += 500) { g.textAlign = r === r1 ? "right" : "center"; g.fillText(r === r1 ? `${r} rpm` : String(r), X(r), y + 4); }
 // Crosshair at the hovered rpm
 if (dy.hov >= r0) {
  const x = Math.round(X(dy.hov)) + 0.5;
  g.strokeStyle = ink; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, y); g.stroke();
  panels.forEach(p => p.ser.forEach(([nm, pts], k) => { const si = p.named ? (nm === "after" ? 0 : 1) : k; const q = pts.find(z => z[0] === dy.hov); if (q) { g.fillStyle = si ? ink2 : pri; g.beginPath(); g.arc(x, p.Y(q[1]), 4, 0, 2 * Math.PI); g.fill(); } }));
 }
}
$("#dyChart").addEventListener("pointermove", e => {
 const G = dy.geo; if (!G) return;
 const rect = e.currentTarget.getBoundingClientRect(), r = Math.round((G.r0 + ((e.clientX - rect.left - G.LM) / G.PW) * (G.r1 - G.r0)) / 100) * 100;
 const has = G.panels.some(p => p.ser.some(([, pts]) => pts.some(q => q[0] === r)));
 dy.hov = has ? r : -1;
 dyDraw();
 const tip = $("#dyTip");
 if (!has) { tip.hidden = true; return; }
 tip.innerHTML = `<b>${r} rpm</b><br>` + G.panels.map(p => p.ser.map(([nm, pts]) => { const q = pts.find(z => z[0] === r); return q ? `${esc(p.lab)}${p.ser.length > 1 || p.named ? ", " + esc(nm) : ""}: <b>${fx(q[1], p.d)}</b> ${esc(p.u)}` : ""; }).filter(Boolean).join("<br>")).filter(Boolean).join("<br>");
 tip.hidden = false;
 const x = G.LM + ((r - G.r0) / (G.r1 - G.r0)) * G.PW, w = tip.offsetWidth, W = $("#dyBox").clientWidth;
 tip.style.left = Math.max(0, Math.min(W - w, x + 14 + w > W ? x - w - 14 : x + 14)) + "px";
});
$("#dyChart").addEventListener("pointerleave", () => { dy.hov = -1; $("#dyTip").hidden = true; dyDraw(); });
addEventListener("resize", () => { if (dy.a && !$("#dyBox").hidden) dyDraw(); });
