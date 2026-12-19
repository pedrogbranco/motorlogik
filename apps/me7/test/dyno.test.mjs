// Virtual dyno on simulated drives: a car with a known engine, mass and drag is driven (cruise in two
// gears, a full-throttle pull in 3rd, two coast-downs), the drive is written as a log in each input
// format (ME7 K-line, VCDS measuring blocks, CAN broadcast, OBD2 PIDs), and the dyno must find the
// numbers again. All car figures here are made up for the test; none is real data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const D = require("../build/core/dyno.js");
const REAL = { vehicles: require("../build/core/vehicles.json").vehicles, gearboxes: require("../build/core/gearboxes.json").gearboxes };

const KERB = 1320, LOAD = 90, CDA = 0.66, CRR = 0.011, TYRE = "225/45R17", EFF = 0.85;
const RATIOS = [3.30, 2.10, 1.45, 1.10, 0.88, 0.72], FINAL = 3.9; // a made-up test box, not a real one
const BOX = { id: "test-box", make: "TEST", code: "TST", ratios: RATIOS, final_drive: FINAL };
const C = D.tyreCircumference(TYRE), RHO = D.airDensity(15, 1013.25), M = KERB + LOAD;
const ov = g => RATIOS[g - 1] * FINAL, rpmOf = (v, g) => (v / C) * 60 * ov(g);
const torque = (rpm, gain = 1) => gain * (rpm < 2000 ? 150 + (rpm - 1000) * 0.08 : rpm < 4500 ? 235 : 235 - (rpm - 4500) * 0.04); // 1.8T-like, Nm
const truePeakPs = (gain = 1) => { let b = 0; for (let r = 2000; r <= 6500; r += 5) b = Math.max(b, (torque(r, gain) * r * 2 * Math.PI) / 60 * EFF / 735.49875); return b; };

/** Drives the car and calls emit(t, s) every 2 ms with s = {rpm, pedal, v (m/s), gear, clutch, wot}. */
function drive(emit, { gain = 1, coast = true } = {}) {
  const dt = 0.002;
  let t = 0;
  const hold = (secs, s) => { for (let k = 0; k < secs / dt; k++) { emit(t, s); t += dt; } };
  for (const [g, kmh] of [[3, 60], [4, 80]]) { const v = kmh / 3.6; hold(6, { rpm: rpmOf(v, g), pedal: 20, v, gear: g, clutch: 0, wot: 0 }); }
  const g = 3;
  let v = (2000 / 60) * C / ov(g);
  hold(1, { rpm: rpmOf(v, g), pedal: 20, v, gear: g, clutch: 0, wot: 0 });
  while (rpmOf(v, g) < 6500) {
    const rpm = rpmOf(v, g), f = (torque(rpm, gain) * ov(g) * EFF) / (C / (2 * Math.PI));
    const a = (f - 0.5 * RHO * CDA * v * v - CRR * M * 9.80665) / (M * (1.04 + 0.0025 * ov(g) ** 2));
    emit(t, { rpm, pedal: 100, v, gear: g, clutch: 0, wot: 1 });
    v += a * dt; t += dt;
  }
  hold(2, { rpm: rpmOf(v, g), pedal: 0, v, gear: g, clutch: 0, wot: 0 });
  if (coast) for (let n = 0; n < 2; n++) {
    v = 125 / 3.6;
    while (v > 28 / 3.6) { emit(t, { rpm: 850, pedal: 0, v, gear: 0, clutch: 1, wot: 0 }); v -= ((0.5 * RHO * CDA * v * v + CRR * M * 9.80665) / (M * 1.02)) * dt; t += dt; }
    hold(2, { rpm: 850, pedal: 0, v, gear: 0, clutch: 1, wot: 0 });
  }
}
// Deterministic noise.
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const q = (x, step) => Math.round(x / step) * step;
/** Calls row(t, s) at about `hz`, with timestamps jittered by `jitter` of the period (K-line and OBD don't keep time). */
function sampler(hz, jitter, row) {
  let next = 0;
  return (t, s) => { if (t >= next) { row(t, s); next = t + (1 / hz) * (1 + jitter * (rnd() * 2 - 1)); } };
}

/** ME7Logger CSV: names, units, aliases, then rows. */
function me7Log(hz = 20, opts) {
  seed = 7;
  const names = ["nmot_w", "vfzg_w", "wped_w", "gangi", "rl_w", "pvdks_w", "pssol_w", "pus_w", "zwout", "lamsoni_w", "lamsbg_w", "dwkrz_0", "dwkrz_1", "tans"];
  let out = `TimeStamp, ${names.join(", ")}\ns, rpm, km/h, %, -, %, hPa, hPa, hPa, grad KW, -, -, grad KW, grad KW, C\nTime, EngineSpeed, VehicleSpeed, AccelPedal, Gear, Load, BoostActual, BoostTarget, Ambient, Timing, Lambda, LambdaTarget, Knock1, Knock2, IntakeAir\n`;
  drive(sampler(hz, 0.25, (t, s) => {
    const load = s.wot ? 150 + s.rpm / 100 : 30, boost = s.wot ? 1013 + 900 : 980;
    out += `${t.toFixed(3)}, ${[q(s.rpm, 0.25), q(s.v * 3.6, 0.01), s.pedal, s.gear, load, boost + gauss() * 10, s.wot ? 1013 + 920 : 980, 1013, s.wot ? 18 : 30, s.wot ? 0.82 : 1, s.wot ? 0.8 : 1, s.wot && s.rpm > 5000 ? 1.5 : 0, 0, 30].map(x => +x.toFixed(4)).join(", ")}\n`;
  }), opts);
  return out;
}
/** VCDS: two measuring blocks, each with its own TIME column, speed in whole km/h, rpm in 10 rpm steps. */
function vcdsLog() {
  seed = 11;
  let out = "Thursday,18,December,2026,10:15:32:22012\nVCDS Version: Release 24.7.0\nData version: 20241204 DS359.0\n\n";
  out += ",,G003F0,G003F1,G003F2,G003F3,,G005F0,G005F1,G005F2,G005F3\n,Group A:,'003,,,,Group B:,'005,,,\n";
  out += ",,Engine Speed,Mass Air Flow,Throttle Valve Angle,Ignition Timing angle,,Engine Speed,Engine Load,Vehicle Speed,Load Status\n";
  out += "Marker,TIME,/min,g/s,%,°BTDC,TIME,/min,%,km/h,\n";
  let last = null, which = 0;
  drive(sampler(7, 0.2, (t, s) => {
    // One block per request, alternating: each block gets about 3.5 rows a second.
    if (which++ % 2 === 0) last = [t.toFixed(2), q(s.rpm, 10), s.wot ? 160 : 20, s.wot ? 85 : 10, s.wot ? 18 : 30];
    else if (last) out += `,${last.join(",")},${t.toFixed(2)},${q(s.rpm, 10)},${s.wot ? 150 : 30},${Math.round(s.v * 3.6)},${s.wot ? "Full Load" : "Part Load"}\n`;
  }));
  return out;
}
/** candump -l: Motor_1 every 10 ms, Bremse_3 every 20 ms with a little noise on each wheel. */
function canLog(opts) {
  seed = 3;
  const lines = [];
  const hex = b => b.map(x => x.toString(16).padStart(2, "0").toUpperCase()).join("");
  let k = 0;
  drive((t, s) => {
    const ts = (1734512345 + t).toFixed(6);
    if (k % 5 === 0) { const r = Math.round(s.rpm / 0.25); lines.push(`(${ts}) can0 280#${hex([s.clutch << 3, 0, r & 255, r >> 8, 0, Math.round(s.pedal / 0.4), 0, 0])}`); }
    if (k % 10 === 0) {
      let val = 0n;
      for (let n = 0; n < 4; n++) val |= BigInt(Math.max(0, Math.round((s.v * 3.6 + gauss() * 0.04) / 0.01)) & 0x7fff) << BigInt(1 + 16 * n);
      lines.push(`(${ts}) can0 4A0#${hex(Array.from({ length: 8 }, (_, i) => Number((val >> BigInt(8 * i)) & 255n)))}`);
    }
    if (k % 25 === 0) lines.push(`(${ts}) can0 288#0000000000000000`); // another frame the dyno skips
    k++;
  }, opts);
  return lines.join("\n") + "\n";
}
/** An OBD app's CSV (wide, Torque-style names): 5 rows a second, speed in whole km/h, throttle not pedal. */
function obdLog(opts) {
  seed = 5;
  let out = "Device Time,Engine RPM(rpm),Speed (OBD)(km/h),Throttle Position(Manifold)(%),Engine Load(%),Intake Manifold Pressure(kPa),Barometric pressure (from vehicle)(kPa)\n";
  drive(sampler(5, 0.3, (t, s) => {
    const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = (t % 60).toFixed(3).padStart(6, "0");
    out += `18-Dec-2026 ${String(10 + hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${ss},${q(s.rpm, 0.25)},${Math.round(s.v * 3.6)},${s.wot ? 86.3 : 14.9},${s.wot ? 95 : 30},${s.wot ? 190 : 98},101\n`;
  }), opts);
  return out;
}
/** One PID per row, semicolons and decimal commas (as some OBD apps export). */
function obdLongLog() {
  seed = 9;
  let out = '"SECONDS";"PID";"VALUE";"UNITS"\n', n = 0;
  const pids = [["Engine RPM", s => q(s.rpm, 0.25), "rpm"], ["Vehicle speed", s => Math.round(s.v * 3.6), "km/h"], ["Accelerator pedal position D", s => s.pedal * 0.82, "%"]];
  drive(sampler(12, 0.3, (t, s) => { const [name, f, u] = pids[n++ % 3]; out += `${t.toFixed(3).replace(".", ",")};"${name}";${String(+f(s).toFixed(2)).replace(".", ",")};"${u}"\n`; }), { coast: false });
  return out;
}

const SET = { mass_kg: KERB, load_kg: LOAD, tyre: TYRE, gearbox: "test-box" };
const DATA = { vehicles: [], gearboxes: [BOX] };
const within = (got, want, pct, what) => assert.ok(Math.abs(got - want) / want < pct / 100, `${what}: ${got} vs ${want} (more than ${pct} % off)`);
const best = r => r.pulls[r.best];

for (const [name, make, kind, pct] of [
  ["ME7 K-line RAM log, 20 samples a second", () => me7Log(20), "kline", 3],
  ["ME7 K-line RAM log, stock 10400 baud (4 a second)", () => me7Log(4), "kline", 5],
  ["VCDS measuring blocks", vcdsLog, "kline", 5],
  ["CAN broadcast (candump)", canLog, "can", 3],
  ["OBD2 PID log", obdLog, "obd", 5],
  ["OBD2 PID log, one PID per row", obdLongLog, "obd", 5],
]) test(`dyno: ${name}`, () => {
  const run = D.readLog(make());
  assert.equal(run.kind, kind);
  const r = D.analyse(run, SET, DATA);
  assert.ok(!r.error, r.error);
  assert.equal(r.pulls.length, 1, JSON.stringify(r.pulls.map(p => [p.startS, p.rpmFrom, p.rpmTo])));
  const p = best(r);
  within(p.peakWheelPs, truePeakPs(), pct, "peak wheel PS");
  assert.equal(p.gear, 3);
  assert.ok(p.rpmFrom < 2600 && p.rpmTo > 6000, `${p.rpmFrom}-${p.rpmTo} rpm`);
  assert.ok(p.peakCrankPsEst > p.peakWheelPs);
  // Stays a measurement: mass, tyre and gearbox as set, nothing estimated there.
  assert.equal(r.used.find(u => u.what === "kerb").estimated, false);
});

test("dyno: Vector ASC capture reads like candump", () => {
  const asc = "date Thu Dec 18 10:15:32.000 am 2026\nbase hex  timestamps absolute\n" + canLog({ coast: false }).trim().split("\n").map(l => {
    const m = l.match(/^\((\d+\.\d+)\) can0 ([0-9A-F]+)#([0-9A-F]*)$/);
    const b = m[3].match(/../g);
    return `   ${(+m[1] - 1734512345).toFixed(6)} 1  ${m[2]}             Rx   d ${b.length} ${b.join(" ")}`;
  }).join("\n");
  const run = D.readLog(asc);
  assert.equal(run.kind, "can");
  within(best(D.analyse(run, SET, DATA)).peakWheelPs, truePeakPs(), 3, "peak wheel PS from ASC");
});

test("dyno: ME7 log shows load, boost, timing, knock and lambda beside the curve", () => {
  const r = D.analyse(D.readLog(me7Log(20)), SET, DATA), row = best(r).curve.find(x => x.rpm === 5500);
  assert.ok(row, "a 5500 rpm bin");
  for (const k of ["load", "boost", "boostTarget", "timing", "knock", "lambda", "lambdaTarget", "iat"]) assert.ok(k in row, k);
  within(row.boost, 0.9, 5, "boost in bar above ambient");
  assert.equal(row.knock, 1.5);
  assert.equal(r.used.find(u => u.what === "pressure").basis, "ambient pressure from the log");
});

test("dyno: coast-down finds CdA and Crr, and gears are learned and matched", () => {
  const run = D.readLog(canLog()), r = D.analyse(run, SET, DATA);
  assert.ok(r.coastdown && !r.coastdown.error, r.coastdown && r.coastdown.error);
  within(r.coastdown.cda, CDA, 5, "CdA");
  within(r.coastdown.crr, CRR, 15, "Crr");
  assert.equal(r.used.find(u => u.what === "cda").basis, "coast-down in this log (2 runs)");
  assert.deepEqual(r.gears.gears.map(x => x.gear), [3, 4]);
  assert.equal(r.gears.matches[0].id, "test-box");
  // A coast-down in a VCDS log (whole km/h) works too, if less precisely.
  const v = D.analyse(D.readLog(vcdsLog()), SET, DATA);
  within(v.coastdown.cda, CDA, 10, "CdA from VCDS");
});

test("dyno: without mass or drag, estimates from the car's sourced figures, and says so", () => {
  // Made-up test cars: an EU kerb mass includes a 75 kg driver; area published.
  const car = { id: "test-car-t1", make: "Test", model: "Car", generation: "T1", body: ["hatch"], kerb_kg: { min: KERB + 75 - 40, max: KERB + 75 + 40, basis: "EU" }, per_engine: [], cd: CDA / 2, frontal_area_m2: 2, confidence: "high", sources: [{ url: "https://example.org/test" }] };
  const others = Array.from({ length: 5 }, (_, n) => ({ id: `other-${n}`, make: "Test", model: `Other${n}`, generation: "T1", body: ["hatch"], kerb_kg: { min: KERB - 10, max: KERB + 10, basis: "DIN" }, cd: 0.33, width_mm: 1760, height_mm: 1450, confidence: "medium" }));
  const data = { vehicles: [car, ...others], gearboxes: [BOX] };
  const base = { load_kg: LOAD, tyre: TYRE, gearbox: "test-box", crr: CRR, coastdown: false };
  const run = D.readLog(me7Log(20, { coast: false }));
  const r = D.analyse(run, { ...base, car: "test-car-t1" }, data);
  const kerb = r.used.find(u => u.what === "kerb"), cda = r.used.find(u => u.what === "cda");
  assert.equal(kerb.value, KERB, "EU kerb minus the 75 kg driver");
  assert.ok(kerb.estimated && /middle of .*EU kerb, 75 kg driver taken off/.test(kerb.basis), kerb.basis);
  within(cda.value, CDA, 0.2, "CdA = Cd × published area");
  assert.match(cda.basis, /published frontal area 2 m²/);
  within(best(r).peakWheelPs, truePeakPs(), 3, "peak from estimates");
  assert.ok(r.notes.some(n => /^Kerb weight is estimated/.test(n)), r.notes.join("\n"));
  assert.deepEqual(r.vehicleSources, ["https://example.org/test"]);
  // A car not in the list, body type given: medians of the sourced hatchbacks.
  const b = D.estimates({ body: "hatch", car: "nobody" }, data);
  assert.equal(b.kerb.kg, KERB);
  assert.equal(b.kerb.confidence, "low");
  within(b.cda.m2, 0.33 * 0.84 * 1.76 * 1.45, 0.5, "CdA from width × height");
  assert.match(b.cda.basis, /^median of 6 sourced hatch cars/);
  // Fewer than five cars of a body type: no median; CdA falls back to the generic value, and the run asks for a mass.
  const none = D.estimates({ body: "estate" }, data);
  assert.equal(none.kerb, undefined);
  assert.equal(none.cda.basis, "generic value for a car");
  assert.match(D.analyse(run, base, data).error, /No kerb weight/);
});

test("dyno: estimates from the real data: 4x4 rules, EU basis, Audi S/RS and luxury makes left out of medians", () => {
  // Audi A3 8L 1.8T quattro: only a front-drive 1.8 T is listed, so a 4x4 takes the top of the range.
  const a3 = D.estimates({ car: "audi-a3-8l", engine: "1.8 T 150", awd: true }, REAL);
  const v = D.findVehicle(REAL.vehicles, "audi-a3-8l");
  assert.equal(a3.kerb.kg, v.kerb_kg.max);
  assert.match(a3.kerb.basis, /top of .* as a 4x4/);
  // Front drive with that engine listed: that variant's figure.
  const fwd = D.estimates({ car: "audi-a3-8l", engine: "1.8 T 150" }, REAL);
  assert.equal(fwd.kerb.kg, v.per_engine.find(p => p.engine === "1.8 T 150").kerb_kg);
  // An EU-basis range: 75 kg off the middle.
  const eu = REAL.vehicles.find(x => x.kerb_kg && x.kerb_kg.basis === "EU" && !(x.per_engine || []).length);
  assert.equal(D.estimates({ car: eu.id }, REAL).kerb.kg, Math.round((eu.kerb_kg.min + eu.kerb_kg.max) / 2 - 75));
  // CdA without a published area: Cd × 0.84 × width × height.
  const w = REAL.vehicles.find(x => x.cd && !x.cd_range && !x.frontal_area_m2 && x.width_mm && x.height_mm);
  within(D.estimates({ car: w.id }, REAL).cda.m2, w.cd * 0.84 * w.width_mm * w.height_mm / 1e6, 0.2, "CdA from dimensions");
  // Medians leave out Porsche, Bentley, Lamborghini and Audi S/RS.
  const all = D.bodyMedian(REAL.vehicles, "coupe", "kerb"), kept = REAL.vehicles.filter(x => (x.body || []).includes("coupe") && D.vehicleKerb(x));
  const skipped = kept.filter(x => ["Porsche", "Bentley", "Lamborghini"].includes(x.make) || (x.make === "Audi" && /(^|[\s/])(S\d|SQ\d|RS\s?\w|TTS)/.test(x.model)));
  assert.ok(skipped.length > 0);
  assert.equal(all.n, kept.length - skipped.length);
  // Every vehicle and gearbox figure has a source.
  for (const x of REAL.vehicles) if (x.kerb_kg || x.cd || x.frontal_area_m2 || x.width_mm) assert.ok(x.sources && x.sources.length, x.id);
  for (const g of REAL.gearboxes) assert.ok(g.sources && g.sources.length, g.id);
});

test("dyno: before and after a map change", () => {
  // Same settings for both, as when comparing two days (the logs' own coast-downs and pressures would differ).
  const S = { ...SET, cda: CDA, crr: CRR, pressure_hpa: 1013.25 };
  const before = D.analyse(D.readLog(me7Log(20)), S, DATA), after = D.analyse(D.readLog(me7AfterLog()), S, DATA);
  const c = D.compare(before, after);
  assert.deepEqual(c.warnings, []);
  within(c.peak.deltaPct, 10, 10, "peak gain about 10 %");
  within(c.peak.afterPs - c.peak.beforePs, truePeakPs(1.1) - truePeakPs(), 15, "peak gain in PS");
  const mid = c.rows.find(r => r.rpm === 4000);
  within(mid.deltaPct, 10, 15, "gain at 4000 rpm");
  // One log with its own ambient pressure (1013 hPa), one without (1013.25 standard): too small to warn about.
  const own = D.compare(D.analyse(D.readLog(me7Log(20)), { ...SET, cda: CDA, crr: CRR }, DATA), D.analyse(D.readLog(me7AfterLog()), { ...SET, cda: CDA, crr: CRR }, DATA));
  assert.deepEqual(own.warnings, []);
  // Different settings make the comparison say so.
  const heavier = D.analyse(D.readLog(me7AfterLog()), { ...S, mass_kg: KERB + 100 }, DATA);
  assert.ok(D.compare(before, heavier).warnings.some(w => /^kerb differs/.test(w)));
});
/** The same drive with 10 % more torque everywhere (a map change), logged the same way. */
function me7AfterLog() {
  seed = 7;
  const names = ["nmot_w", "vfzg_w", "wped_w", "gangi"];
  let out = `TimeStamp, ${names.join(", ")}\n`;
  drive(sampler(20, 0.25, (t, s) => { out += `${t.toFixed(3)}, ${q(s.rpm, 0.25)}, ${q(s.v * 3.6, 0.01)}, ${s.pedal}, ${s.gear}\n`; }), { gain: 1.1 });
  return out;
}

test("dyno: refuses logs it can't use, and says why", () => {
  assert.throws(() => D.readLog("TimeStamp, tmot, tans\n0, 80, 30\n0.1, 80, 30\n"), /no engine rpm/);
  assert.throws(() => D.readLog("TimeStamp, nmot_w, tmot\n" + Array.from({ length: 20 }, (_, i) => `${i / 10}, 3000, 80`).join("\n")), /no road speed/);
  const idle = D.analyse(D.readLog("TimeStamp, nmot_w, vfzg_w, wped_w\n" + Array.from({ length: 200 }, (_, i) => `${i / 20}, 2000, 50, 20`).join("\n")), SET, DATA);
  assert.match(idle.error, /No pull found/);
});
