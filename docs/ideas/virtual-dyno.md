# Virtual dyno in Motorlogik (K-line, CAN or OBD data)

Status: built 2026-12-18, first in Motorlogik ME7. It was first written up on 2026-12-17 from the cansniff
work in the VASCO repo, which has its own CAN-only dyno. The two are separate: Motorlogik has its
own code and its own copy of the data, and neither imports from the other.

It reads logs only. Nothing in it talks to an ECU or sends anything on a bus.

## What was built

- **`core/ui/parts/dyno.js`**: all the maths and log reading, with no DOM. The page includes it, and the
  build copies it to `build/core/dyno.js` for the command line and MCP server. `defmodel.js` is shared
  the same way.
- **The `dyno` feature** (`features` in `family.json`). ME7 has it; the other families do not yet.
  With it, the build:
  - copies `dyno.js`, `vehicles.json` and `gearboxes.json` to `build/core`
  - puts a trimmed copy of the data in the page (`/*DYNODATA*/null`): the fields the estimates need, the
    vehicle source URLs, no tooth counts or notes. This is about 350 KB.
  - turns on the `@@if dyno@@` blocks in the template, CSS, command line and MCP server.
- **Page**: a Dyno card in ME7's Log tab (`core/ui/parts/dyno.html`, `dynoui.js`).
  - "Run on the open log" uses the log already open in the Log tab, or "Open a pull log" reads any
    supported file. "Compare with another log" overlays a second pull.
  - The car settings are kept in localStorage: car (searchable), engine, body, 4x4, kerb weight, load,
    tyre, CdA, Crr, air temperature and pressure, and DIN 70020 correction.
  - Chart panels share one rpm axis and each has its own scale, never two on one panel: wheel power
    (with the crank estimate), wheel torque, boost actual/target, timing with knock retard,
    lambda actual/target, and load. Hovering shows a crosshair and the values.
  - A table per 100 rpm (or before/after/delta). "What these numbers rest on" lists every value
    used, marked estimated or not, with its basis, confidence and the car's source links.
- **Command line**: `motorlogik-me7 dyno <log> [<after-log>] [--car id --engine name --awd --mass
  --load --tyre --gearbox --cda --crr --temp --pressure --din --loss --no-coast]` and
  `motorlogik-me7 dyno-cars [words]`. Add `--json` for the full result.
- **MCP**: tools `dyno` (with optional `after` for before/after) and `dyno_cars`.
- **Tests**: `apps/me7/test/dyno.test.mjs`. A simulated car with a known engine, mass and drag drives
  cruise in 3rd and 4th, a full-throttle pull in 3rd and two coast-downs. The drive is written as:
  - an ME7Logger CSV at 20 and at 4 samples/s
  - a VCDS CSV (two blocks, whole km/h)
  - a candump capture and the same as Vector ASC
  - an OBD app CSV (5/s, whole km/h, throttle instead of pedal)
  - an OBD CSV with one PID per row (semicolons, decimal commas)

  The dyno must find the peak wheel power within 3 % (CAN, fast K-line) or 5 % (slow K-line, VCDS,
  OBD). On the simulated logs it lands within about 1 %. The tests also check:
  - CdA within 5 % and Crr within 15 % from the coast-down
  - gear learning and gearbox matching
  - the estimate path, on made-up test cars and on the real data
  - before/after (+10 % torque found as +10 %, and a warning when the two runs used different settings)
  - that logs the dyno can't use are refused with the reason

The card was checked in a browser on 2026-12-19 with simulated logs in every format and a before/after
pair: each panel draws, the hover readout works, the estimates list shows each value's basis, and the
console stays clean. Not yet tried on a real log from the car.

## Data sources, best first

The dyno needs engine rpm and road speed over time. Pedal and gear help. `readLog` finds out what it was given.

1. **K-line**
   - ME7 RAM logs: ME7Logger-style CSV, including Motorlogik's own logger, with `nmot_w`, `vfzg_w`,
     `wped_w` and `gangi`.
   - KWP1281/KWP2000 measuring blocks: VCDS CSV. Each block has its own TIME column, and each value
     keeps its block's time.
   - Beside the curve, per 100 rpm: load `rl_w`, boost `pvdks_w` against `pssol_w`/`plsol_w` (bar
     above ambient), timing `zwout`, knock retard `dwkrz_0..3` (worst cylinder), lambda `lamsoni_w`
     against `lamsbg_w`, intake air `tans`.
   - Ambient pressure `pus_w` sets the air density when the person gives none.
2. **CAN broadcast**: candump (`-l` and `-ta`), Vector ASC, or CSV of time, id and data.
   - VW PQ Motor_1 `0x280`: rpm, pedal, the ECU's inner torque % and the clutch switch.
   - VW PQ Bremse_3 `0x4A0`: four wheel speeds.
   - Bit positions are from opendbc `vw_pq.dbc`.
   - The four wheel speeds catch wheelspin: samples where they disagree are dropped.
3. **OBD2 PIDs**: CSV from an OBD app, wide (Torque-style names such as `Engine RPM(rpm)`) or one PID per
   row (`SECONDS;PID;VALUE;UNITS`).
   - It reads rpm (0x0C), speed (0x0D), pedal (0x49/0x5A) or throttle (0x11), load (0x04), MAP (0x0B)
     and barometric pressure (0x33).
   - The result says it is low-resolution.

## The method

- Pulls: full throttle in one gear, rpm climbing, at least 2 s and 1200 rpm.
  - Full throttle means pedal ≥ 85 %, or 90 % of the log's highest pedal value when that is lower: OBD
    pedal D tops out near 80 %.
  - From throttle only, it means 90 % of the log's highest throttle (at least 60 %). With neither,
    rpm climbing faster than 300 rpm/s counts.
  - The tail at the limiter, where rpm stops climbing, is cut.
- `F = m_eff·a + ½·ρ·CdA·v² + Crr·m·g`, wheel power = `F·v`.
  - `m_eff = m·(1.04 + 0.0025·overall_ratio²)`, where m is the kerb weight plus load (default 90 kg).
  - The overall ratio is the pull's rpm per km/h × 3.6 × tyre circumference / 60.
- Acceleration is the least-squares slope (Savitzky-Golay first derivative) over ±max(0.25 s, 3 samples).
- Where speed is coarse (steps ≥ 0.1 km/h) or slow (< 15/s), which is all K-line and OBD logs, speed
  comes from rpm divided by the pull's median rpm per km/h instead.
  - In one gear rpm is proportional to speed and far finer than 1 km/h.
  - A sample whose rpm per km/h jumps (wheelspin, clutch slip) is dropped.
- The curve is the median per 100 rpm bin. Wheel torque is given at engine rpm (P/ω_engine).
- Crank figures are estimates: wheel / (1 − loss), with loss 0.12 for front or rear drive and 0.15 for
  a 4x4, or as set.
- Air density is `p / (287.05 · T)`. DIN 70020 correction `(1013/p)·√(T/293)` is optional.
- Coast-down: stretches with the pedal off, rpm near idle or the clutch in, speed falling and above
  25 km/h, each at least 5 s.
  - It fits `a = −Crr·g − (ρ·CdA / 2m)·v²` by least squares, with `m·1.02` for parts that still turn.
  - It warns when the result is outside what cars and tyres have, or when there was only one run.
  - When the person sets no CdA or Crr, a plausible coast-down in the same log is used.
- Gears: rpm per km/h is clustered over stretches held 3 s or more.
  - With a tyre size the clusters become overall ratios, matched against `gearboxes.json` (within 5 %).
  - Gear numbers come from the chosen gearbox or the best match. ME7's `gangi` wins when logged.

## Estimates when the person skips the calibration

Each value comes from the first of these that has it, and the result says which:

- **Kerb weight**: the person's own value. Else the car's entry in `vehicles.json`:
  - The engine's own variant, filtered by body and by drive (a variant with the other drive is never used).
  - Else the range: a 4x4 with no listed variant takes the top, anything else the middle.
  - EU kerb weights (which include a 75 kg driver) have 75 kg taken off.
  - Else the median of the car's body type, needing at least 5 sourced cars and leaving out Porsche,
    Bentley, Lamborghini and Audi S/RS (also in shared entries like "S5 / RS 5" and "TTS / TT RS").
  - Else no result: the dyno asks for the weight, because mass moves the power one for one.
- **CdA**: the person's value, else a coast-down in the log, else:
  - Cd (or the middle of its range) × the published frontal area.
  - Else Cd × 0.84 × width × height.
  - Else the body-type median (same rules).
  - Else a generic 0.70 m².
- **Crr**: the person's value, else the coast-down, else 0.012.
- **Tyre** (only for the rotating-mass term and gears): else 205/55R16, said so. **Air**: else 15 °C,
  and the pressure from the log or 1013.25 hPa.

For the author's car (Audi A3 8L 1.8T quattro): the only 1.8 T variant listed is front-drive. As a 4x4
it takes the top of the 1050–1320 kg range (the source doesn't say whether that includes a driver).

## Data files

`core/data/vehicles.json` (333 VW Group generations) and `core/data/gearboxes.json` (778 gearbox codes)
were copied on 2026-12-18 from the VASCO repo: `tools/cansniff`, branch `feat/cansniff-dyno-estimates`,
commit ff9b1ed.

Each file has a `copied_from` key saying so. Otherwise they are unchanged, and Motorlogik keeps them
as its own copies.

Every figure carries a source. Fields no source gave are null: five vehicle entries have no figures at
all. Never add a number from memory; a wrong ratio or weight gives wrong results.

Known caveats, from the files' own notes:
- Some vehicle spot-checks were made from the checker's knowledge rather than a fetched page.
- Gearbox gaps: 09M, 01J (CVT), most Mk5/Mk6-era 02Q/0A4/0AF, DQ381, Mercedes final drives.

## Expected accuracy and what isn't done

- Repeat runs ±2–3 %. Absolute against a chassis dyno about ±5–10 %, mostly from mass, drag and
  drivetrain loss.
- Not done yet:
  - The dyno in the EDC15, M3.8, EDC16 and MED9 apps: turn on the feature and add the card to their pages.
  - Combining several pulls of one log into one curve.
  - OBD responses inside a raw CAN capture (0x7E8).
  - PQ Getriebe frames for the gear.
