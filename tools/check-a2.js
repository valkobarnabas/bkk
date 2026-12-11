#!/usr/bin/env node
/*
 * Developer check: on every A2 poster, where does the High Crossing spur sit relative to East Springs?
 *   node tools/check-a2.js [route]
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
const want = process.argv[2] || "A2";
for (const st of pack.stops) {
  const rs = st.routes.filter((x) => !x.s).map((x) => x.n);
  if (!rs.length) continue;
  for (const cfg of A.build(ctx, st.code, rs, {})) {
    if (!cfg.routes.some((r) => r.label === want)) continue;
    const its = cfg.items;
    const iES = its.findIndex((it) => /^East Springs$/i.test(it.name));
    const spur = its.map((it, i) => (it.lane ? i : -1)).filter((i) => i >= 0);
    if (iES < 0 && !spur.length) continue;
    const firstSpur = spur.length ? spur[0] : -1;
    const bad = iES >= 0 && firstSpur >= 0 && firstSpur < iES;
    console.log(
      `${bad ? "BAD " : "ok  "}${cfg.routes.map((r) => r.label).join("+")} @${st.code} ${st.name}: ` +
        its.map((it, i) => (it.lane ? "[" : "") + it.name.replace(/ at .*/, "") + "(" + it.min + ")" + (it.lane ? "]" : "")).join(" > ")
    );
  }
}
