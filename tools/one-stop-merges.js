#!/usr/bin/env node
/*
 * Developer helper: list the merged posters whose line has just one stop below the stop bar
 * (routes that were merged only by the single-shared-stop rule).
 *   node tools/one-stop-merges.js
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
const rows = [];
for (const st of pack.stops) {
  const rs = st.routes.filter((x) => !x.s).map((x) => x.n);
  if (!rs.length) continue;
  for (const cfg of A.build(ctx, st.code, rs, {})) {
    if (cfg.items.length !== 1 || cfg.routeNames.length < 2) continue;
    rows.push(`${cfg.routes.map((r) => r.label).join("+")}  @${st.code} ${cfg.stopName}  ->  ${cfg.items[0].name} #${cfg.items[0].id}`);
  }
}
console.log(rows.length + " merged one-stop posters");
for (const r of rows) console.log("  " + r);
