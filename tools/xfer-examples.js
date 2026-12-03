#!/usr/bin/env node
/*
 * Developer helper: show how far near-transfer squares now run past the column edge, next to the old layout.
 *   node tools/xfer-examples.js [every-nth-poster] [out-dir]
 * Writes before/after crops (HTML) for the worst, a tight-packed and a typical example.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const Module = require("module");
const root = path.join(__dirname, "..");
const step = Number(process.argv[2] || 4);
const outDir = path.resolve(process.argv[3] || path.join(root, "xfer-examples"));
fs.mkdirSync(outDir, { recursive: true });

const file = path.join(root, "js/poster-core.js");
let base = fs.readFileSync(file, "utf8");
const hookLine = "drawTransferLine(d, items2.map((p) => ({ ...p, x: p.x + ox })), yy);";
if (!base.includes(hookLine)) throw new Error("hook anchor");
base = base.replace(hookLine, `if (global.__xf) global.__xf({ items: items2, ox, colW: COL_W, y: d.Y(yy), code: it.code, name: it.name, tight: L.xf.tight, badgeW });\n          ${hookLine}`);

function load(src) {
  const m = new Module(file, null);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  return m.exports;
}
function swap(src, a, b) {
  if (!src.includes(a)) throw new Error("old-layout anchor: " + a.slice(0, 50));
  return src.replace(a, b);
}
let old = base;
old = swap(old, "const XFER_SLACK = 8;", "const XFER_SLACK = 0;");
old = swap(old, "for (const [slack, tight] of [[10, false], [XFER_ORPHAN, true]]) {", "for (const [slack, tight] of []) {");
old = swap(old, "const over = run(true, 10);", "const over = run(true, 8);");
old = swap(old, "const need = badgeW(r.n) + (last && g.walk ? 1.8 + 11.2 +", "const need = bw + (last && g.walk ? 11.2 +");
const PN = load(base);
const PO = load(old);

const S = require(path.join(root, "js/served.js"));
const A = require(path.join(root, "js/adapter.js")).create(S);
const ld = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, "data", f))));
const pack = ld("pack.json.gz");
const ctx = A.prepare(pack, ld("served.json.gz"));
const opts = { fit: "letter", plainTransfers: true };

function run(P, cfg) {
  const rows = [];
  global.__xf = (r) => rows.push(r);
  const res = P.render(cfg, opts);
  global.__xf = null;
  const sc = /<g transform="translate\(([\d.-]+) ([\d.-]+)\) scale\(([\d.]+)\)">/.exec(res.svg);
  return { res, rows, tx: sc ? Number(sc[1]) : 0, ty: sc ? Number(sc[2]) : 0, sc: sc ? Number(sc[3]) : 1 };
}
const rightEdge = (r) => Math.max(...r.items.filter((i) => i.t === "badge").map((i) => i.x + r.badgeW(i.r.n)));

const found = [];
let k = 0;
let nearRows = 0;
let over = 0;
let tightRows = 0;
const hist = {};
for (const st of pack.stops) {
  const rs = st.routes.filter((x) => !x.s).map((x) => x.n);
  if (!rs.length) continue;
  for (const cfg of A.build(ctx, st.code, rs, {})) {
    if (k++ % step) continue;
    let a;
    try {
      a = run(PN, cfg);
    } catch (e) {
      continue;
    }
    for (const r of a.rows) {
      if (!r.items.some((i) => i.t === "badge" && i.r.near)) continue;
      nearRows++;
      const ov = rightEdge(r) - (r.colW - 2);
      if (ov > 0.5) {
        over++;
        if (r.tight) tightRows++;
        const b = String(Math.ceil(ov / 2) * 2);
        hist[b] = (hist[b] || 0) + 1;
        found.push({ stop: st.code, routes: cfg.routes.map((t) => t.label), cfg, ov, tight: r.tight, code: r.code });
      }
    }
  }
}
console.log(`transfer rows with near squares: ${nearRows}; running past the column's right edge (xmax): ${over} (${tightRows} of them packed tighter)`);
console.log("past the edge by (pt, bucketed):", JSON.stringify(hist));

const pick = [];
const worst = found.filter((f) => !f.tight).sort((x, y) => y.ov - x.ov)[0];
const tight = found.filter((f) => f.tight).sort((x, y) => y.ov - x.ov)[0];
const sorted = found.slice().sort((x, y) => x.ov - y.ov);
const typical = sorted[Math.floor(sorted.length / 2)];
for (const [label, f] of [["worst", worst], ["tight", tight], ["typical", typical]]) if (f) pick.push({ label, ...f });

const Z = 2.6;
const px = (v) => (v * 96) / 72;
for (const f of pick) {
  const parts = [];
  for (const [title, P] of [["before", PO], ["after", PN]]) {
    const a = run(P, f.cfg);
    const row = a.rows.find((r) => r.code === f.code && r.items.some((i) => i.t === "badge" && i.r.near) && rightEdge(r) - (r.colW - 2) > -1e9);
    // the row of this stop with near squares that reaches farthest right
    const mine = a.rows.filter((r) => r.code === f.code && r.items.some((i) => i.t === "badge" && i.r.near));
    const r = mine.sort((x, y) => rightEdge(y) - rightEdge(x))[0] || row;
    const ox = a.tx + a.sc * r.ox;
    const edge = ox + a.sc * r.colW; // column's nominal right edge on the page (pt)
    const y = a.ty + a.sc * r.y;
    const x0 = ox - 4;
    const w = a.sc * r.colW + 70;
    const h0 = y - 34;
    const H = 62;
    const svg = a.res.svg;
    parts.push(
      `<div class="cell"><div class="t">${title}${title === "after" && f.tight ? " (tight packing)" : ""}</div>` +
        `<div class="crop" style="width:${px(w * Z)}px;height:${px(H * Z)}px">` +
        `<div style="position:absolute;left:${-px(x0 * Z)}px;top:${-px(h0 * Z)}px;transform-origin:0 0;transform:scale(${Z})">${svg}</div>` +
        `<div class="edge" style="left:${px((edge - x0) * Z)}px"></div>` +
        `<div class="nbr" style="left:${px((edge + 16 * a.sc - x0) * Z)}px"></div>` +
        `</div></div>`
    );
  }
  const html =
    `<!DOCTYPE html><html><head><meta charset="utf-8"><style>` +
    `body{margin:10px;font:13px Arial;background:#fff}.cell{margin:0 0 12px}.t{font-weight:bold;margin:2px 0}` +
    `.crop{position:relative;overflow:hidden;border:1px solid #bbb}` +
    `.edge{position:absolute;top:0;bottom:0;width:0;border-left:1.5px dashed #e00}` +
    `.nbr{position:absolute;top:0;bottom:0;width:0;border-left:1.5px dashed #06c}` +
    `.leg{margin:4px 0 10px}</style></head><body>` +
    `<div class="leg"><b>${f.label}</b>: ${f.routes.join("+")} at stop ${f.stop}, past the edge by ${f.ov.toFixed(1)} pt (poster pt, before scaling). ` +
    `<span style="color:#e00">red = column edge</span>, <span style="color:#06c">blue = where the next column or the table starts</span></div>` +
    parts.join("") +
    `</body></html>`;
  const name = `${f.label}-${f.routes.join("-")}-${f.stop}.html`;
  fs.writeFileSync(path.join(outDir, name), html);
  console.log("wrote", name, `(overshoot ${f.ov.toFixed(1)} pt${f.tight ? ", tight" : ""})`);
}
