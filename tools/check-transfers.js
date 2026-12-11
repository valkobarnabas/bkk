#!/usr/bin/env node
/*
 * Developer check: audit every transfer the adapter shows, with a stricter, independent test.
 *
 *   node tools/check-transfers.js            every poster
 *   node tools/check-transfers.js 4          every 4th poster
 *
 * Wraps served.transfersForStop and, for each route it returns, re-checks against the raw
 * timetable ("clock") and pattern data:
 *   LOOSE      the two routes never truly run at the same time on a shared day
 *              (the live test only asks "does the other route's last trip come after the poster
 *              route's first trip?", so a route that starts after the poster route stops passes)
 *   NO-CLOCK   shown, but the stop has no timetable for that route
 *   MISMATCH   pattern data and timetable disagree about whether the route leaves this stop
 *   MISSED     routes at the stop that the timetable says leave it, but were dropped as
 *              "does not depart here" by the pattern data (can hide a real transfer)
 *   EMPTY-END  a terminal with no transfer at all although routes serve it or a stop nearby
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
const step = Number(process.argv[2] || 1);
const low = (s) => String(s).toLowerCase();
const hm = (m) => `${Math.floor(m / 60) % 24}:${String(Math.round(m % 60)).padStart(2, "0")}`;

const strict = (from, to) => {
  for (const f of from)
    for (const t of to) {
      if (!(f.days || []).some((d) => (t.days || []).includes(d))) continue;
      if (f.first <= t.last && t.first <= f.last) return true;
    }
  return false;
};

const flags = new Map();
function flag(kind, poster, stop, route, note) {
  const k = [kind, poster, stop, route].join("|");
  if (!flags.has(k)) flags.set(k, { kind, poster, stop, route, note });
}

const real = S.transfersForStop;
S.transfersForStop = function (stopCode, posterRoute, radius, pk, opts, fromBoards) {
  const x = real.apply(this, arguments);
  const clock = pk.clock;
  if (!clock) return x;
  const own = S.clockSpans(clock, stopCode, posterRoute, fromBoards);
  const from = (opts && opts.fromSpans) || (own && own.length ? own : null);
  const check = (r, at, near) => {
    const to = S.clockSpans(clock, at, r.n, null) || [];
    if (!to.length) return flag("NO-CLOCK", posterRoute, stopCode, r.n + (near ? "@" + at : ""), "no timetable for it at " + at);
    if (from && from.length && !strict(from, to)) {
      const f = from.map((s) => `${s.days.join("/")} ${hm(s.first)}-${hm(s.last)}`).join("; ");
      const t = to.map((s) => `${s.days.join("/")} ${hm(s.first)}-${hm(s.last)}`).join("; ");
      flag("LOOSE", posterRoute, stopCode, r.n + (near ? "@" + at : ""), `poster ${f}  vs  ${r.n} ${t}`);
    }
  };
  for (const r of x.same) check(r, stopCode, false);
  for (const o of x.others) check(o.r, o.code, true);
  for (const r of (pk.stopRoutes || {})[stopCode] || []) {
    if (low(r.n) === low(posterRoute) || (opts && opts.excludeSchool && r.s)) continue;
    const spans = S.clockSpans(clock, stopCode, r.n, null) || [];
    const pat = S.routeDepartsFrom(pk, r.n, stopCode);
    if (spans.length && !pat) flag("MISSED", posterRoute, stopCode, r.n, "timetable has departures, patterns say it ends here");
    if (!spans.length && pat) flag("MISMATCH", posterRoute, stopCode, r.n, "patterns say it leaves, timetable empty");
  }
  return x;
};

let n = 0;
let k = 0;
let empty = 0;
for (const st of pack.stops) {
  const rs = st.routes.filter((x) => !x.s).map((x) => x.n);
  if (!rs.length) continue;
  for (const cfg of A.build(ctx, st.code, rs, {})) {
    if (k++ % step) continue;
    n++;
    for (const it of cfg.items || []) {
      if (!it.terminal || (it.groups && it.groups.length)) continue;
      const any = (cfg.routes || []).map((r) => r.label).join("+");
      // what is around, ignoring times
      const sv = ctx.served;
      const o = (sv.geo || {})[it.code];
      const around = new Set();
      if (o)
        for (const [c, g] of Object.entries(sv.geo)) {
          const dy = (g.lat - o.lat) * 111320;
          const dx = (g.lon - o.lon) * 111320 * Math.cos((o.lat * Math.PI) / 180);
          if (Math.hypot(dx, dy) / 0.3048 > 250) continue;
          for (const r of sv.stopRoutes[c] || []) {
            if (r.s || low(r.n) === low(cfg.routes[0].route || any)) continue;
            if (S.routeDepartsFrom(sv, r.n, c)) around.add(r.n + (c === it.code ? "" : "@" + c));
          }
        }
      flag("EMPTY-END", any, it.code, "-", `${it.name}: nothing shown; routes leaving within range ignoring times: ${[...around].join(" ") || "none"}`);
      empty++;
    }
  }
}

const by = new Map();
for (const f of flags.values()) {
  if (!by.has(f.kind)) by.set(f.kind, []);
  by.get(f.kind).push(f);
}
console.log(`${n} posters checked`);
for (const [kind, list] of by) {
  console.log(`\n== ${kind}: ${list.length}`);
  for (const f of list.slice(0, 400)) console.log(`  ${f.poster} @${f.stop}  ${f.route}  ${f.note}`);
}

