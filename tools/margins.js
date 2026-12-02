#!/usr/bin/env node
/*
 * Developer check: left and right ink margins of a poster (in poster units, before fit-to-letter scaling).
 *   node tools/margins.js 1718 C
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const root = path.join(__dirname, "..");
const S = require(path.join(root, "js/served.js"));
const A = require(path.join(root, "js/adapter.js")).create(S);
const P = require(path.join(root, "js/poster-core.js"));
const load = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, "data", f))));
const pack = load("pack.json.gz");
const ctx = A.prepare(pack, load("served.json.gz"));
const [stop, routes] = process.argv.slice(2);
for (const cfg of A.build(ctx, stop, routes.split(","), {})) {
  const r = P.render(cfg, {});
  const svg = r.svg;
  const W = r.width;
  let lo = Infinity;
  let hi = -Infinity;
  for (const m of svg.matchAll(/<rect x="([\d.-]+)" y="[\d.-]+" width="([\d.]+)"/g)) {
    const x = Number(m[1]);
    const w = Number(m[2]);
    if (w >= W - 0.5) continue; // page background
    lo = Math.min(lo, x);
    hi = Math.max(hi, x + w);
  }
  const src = /<text class="fr" transform="translate\(([\d.-]+) /.exec(svg);
  const qr = /<g transform="translate\(([\d.-]+) [\d.-]+\) scale\(([\d.]+)\)" shape-rendering/.exec(svg);
  console.log(`${cfg.routes.map((t) => t.label).join("+")}  W=${W}`);
  console.log(`  rects: left margin ${lo.toFixed(1)}, right margin ${(W - hi).toFixed(1)}`);
  if (src) console.log(`  source text baseline x=${src[1]} (${(W - Number(src[1])).toFixed(1)} from right edge)`);
  if (qr) console.log(`  QR group starts x=${qr[1]}`);
}
