// Every map of an imported definition gets its own name: WinOLS map packs leave names empty and
// keep the same map in several folders, and maps are found by name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { nameObjects } = require("../build/core/tools.js");

test("empty names come from the description or the address; taken names get a number", () => {
  const ids = nameObjects({ objects: [
    { id: "KFMIRL", address: "0x150CC" },
    { id: "", description: "(KFMIRL) Engine load desired", address: "0x150CC" },
    { id: "", description: "Soll-Drehzahl bei Servolenkung (NFSSL)", address: "0x1" },
    { id: "", description: "ESKONF", address: "0x10C4F" },
    { id: "", description: "Map", address: "0x1cd54" },
    { id: "kfmirl", address: "0x2" },
    { key: "TEMIN", address: "0x3" },
  ] }).objects.map(o => o.id);
  assert.deepEqual(ids, ["KFMIRL", "KFMIRL_3", "NFSSL", "ESKONF", "Map_1CD54", "kfmirl_2", "TEMIN"]);
});

test("a map's own name wins over a copy named from its description, wherever the copy is", () => {
  const ids = nameObjects({ objects: [
    { id: "", description: "(KFTARX) My maps copy", address: "0x1D000" },
    { id: "KFTARX", address: "0x1D000" },
  ] }).objects.map(o => o.id);
  assert.deepEqual(ids, ["KFTARX_2", "KFTARX"]);
});

test("naming twice changes nothing", () => {
  const model = nameObjects({ objects: [{ id: "" , description: "(KFMIRL)", address: "0x1" }, { id: "KFMIRL", address: "0x2" }, { id: "", address: "0x3" }] });
  const once = model.objects.map(o => o.id);
  assert.deepEqual(nameObjects(model).objects.map(o => o.id), once);
});
