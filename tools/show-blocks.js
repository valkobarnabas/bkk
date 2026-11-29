#!/usr/bin/env node
/*
 * Developer helper: print the timetable blocks of the posters for a stop.
 *   node tools/show-blocks.js 1234 81,82
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const root = path.join(__dirname, "..");
const S = require(path.join(root, "js/served.js"));
const A = require(path.join(root, "js/adapter.js")).create(S);
const load = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, "data", f))));
const pack = load("pack.json.gz");
const ctx = A.prepare(pack, load("served.json.gz"));
const [stop, routes] = process.argv.slice(2);
for (const cfg of A.build(ctx, stop, routes.split(","), {})) {
  console.log("POSTER", cfg.routes.map((t) => t.label).join(" + "));
  for (const dd of cfg.dests) {
    console.log("  DEST", dd.title || dd.sign, "|", dd.routes.join("/"), dd.notes ? JSON.stringify(dd.notes) : "");
    for (const b of dd.blocks) {
      const star = b.times.filter((t) => t[3]).map((t) => `${t[0]}:${String(t[1]).padStart(2, "0")}${["", "*", "\u00a7"][t[3]]}`);
      console.log(`    ${b.label}: ${b.times.length} times${star.length ? " marked " + star.join(" ") : ""}${b.notes && b.notes.length ? " notes " + JSON.stringify(b.notes) : ""}`);
    }
  }
}
