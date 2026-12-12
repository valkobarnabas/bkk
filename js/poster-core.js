/**
 * BKK-style stop poster renderer.
 *
 *   const { svg, width, height, info } = BKKPoster.render(cfg, { logo: dataUri });
 *
 * `cfg` comes from adapter.js (see the object it returns). The renderer
 * measures text with the bundled Fira Sans metrics, searches for the smallest
 * page that fits the stop diagram and the time boxes, and returns one SVG.
 * Coordinates inside this file follow the old reportlab layout: the origin is
 * the bottom-left corner of the page, y grows upward. The Doc helper flips
 * them when it writes SVG.
 *
 * Works in Node and in the browser (no DOM access).
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory(require("./font-metrics.js"));
  else root.BKKPoster = factory(root.BKK_FONT_METRICS);
})(typeof globalThis !== "undefined" ? globalThis : this, function (METRICS) {
  "use strict";

  // ------------------------------------------------------------ constants
  const MBLUE = "#2272B5";
  const NAVY = "#333366";
  const NAVY_DARK = "#1d1b45";
  const BAR_BG = "#131747"; // stop bar background
  const BAR_BG_DIM = "#090a26"; // ... for navy routes
  let AMBER = "#f5a623"; // (a few colours change in black-and-white mode, see setPalette)
  const LED_BG = "#0c0c0c";
  const PM_FILL = "#d6d6d6";
  const INK = "#111111";
  let GREY = "#666666";
  let DGREY = "#444444";
  const YELLOW = "#ffd200";
  const WHITE = "#ffffff";
  const BLACK = "#000000";
  const BW_TILE = "#4a4a4a"; // header route tiles (and the route line) in black-and-white mode
  const BW_XFER = "#6b6b6b"; // at-stop transfer squares: a little lighter, to stand out from the route line

  // Black-and-white mode is a design of its own, not the colours turned grey: routes are told
  // apart by their letters, "at the stop" is solid black and "near" is white with a dashed
  // border, termini are bullseyes, the LED text is white, and the greys are darker.
  let BWM = false;
  function setPalette(bw) {
    BWM = !!bw;
    AMBER = BWM ? WHITE : "#f5a623";
    GREY = BWM ? "#2a2a2a" : "#666666";
    DGREY = BWM ? "#111111" : "#444444";
  }

  const DASH_LEN = 1.8; // "continues" dashes on the route line
  const DASH_PITCH = 2.8;
  const TAIL_LEN = 7; // solid line between the last stop of a column and the dashes
  const PORTRAIT_MIN = 0.5; // fit-to-letter stays upright unless it must shrink below this
  const LETTER_W = 612; // US Letter, points
  const LETTER_H = 792;
  const M = 28; // page margin
  const COL_W0 = 238; // diagram column width (default)
  const RW0 = 294; // time-table column width (default)
  const COL_PITCH0 = () => COL_W0 + 16;
  let COL_W = COL_W0; // current widths: see setGeo()
  let COL_PITCH = COL_W + 16;
  let RW = RW0;
  const LINE_REL = 34; // route line x, relative to the column
  const SPUR_REL = LINE_REL + 26;
  const FOOT_TOP = M + 2 + 64; // top of the footer boxes
  const DIAG_BOTTOM = FOOT_TOP + 18; // lowest y a diagram row may reach

  const WALK_PATHS = [
    "M9.5 1.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M6.44 3.752A.75.75 0 0 1 7 3.5h1.445c.742 0 1.32.643 1.243 1.38l-.43 4.083a1.8 1.8 0 0 1-.088.395l-.318.906.213.242a.8.8 0 0 1 .114.175l2 4.25a.75.75 0 1 1-1.357.638l-1.956-4.154-1.68-1.921A.75.75 0 0 1 6 8.96l.138-2.613-.435.489-.464 2.786a.75.75 0 1 1-1.48-.246l.5-3a.75.75 0 0 1 .18-.375l2-2.25Z",
    "M6.25 11.745v-1.418l1.204 1.375.261.524a.8.8 0 0 1-.12.231l-2.5 3.25a.75.75 0 1 1-1.19-.914zm4.22-4.215-.494-.494.205-1.843.006-.067 1.124 1.124h1.44a.75.75 0 0 1 0 1.5H11a.75.75 0 0 1-.531-.22Z",
  ];

  // ------------------------------------------------------------ text metrics
  function sw(text, font, size) {
    const m = METRICS[font];
    let w = 0;
    for (const ch of String(text)) {
      const a = m.adv[ch.codePointAt(0)];
      w += a == null ? m.def : a;
    }
    return (w * size) / m.upm;
  }

  function ledWidth(text, fs = 6.2, track = 0.55) {
    let w = 0;
    for (const ch of String(text)) w += sw(ch, "LED", fs) + track;
    return w - track + 8;
  }

  /** Shrink (then truncate) an LED sign so it fits `maxW`. */
  function fitLed(text, maxW, fs, track, minFs) {
    let f = fs;
    while (ledWidth(text, f, track) > maxW && f > minFs) f = Math.round((f - 0.2) * 10) / 10;
    let t = String(text);
    while (ledWidth(t, f, track) > maxW && t.length > 3) t = t.slice(0, -2);
    if (t !== text) t = t.replace(/\s+$/, "") + "\u2026";
    return { text: t, fs: f };
  }

  function wrapText(text, font, size, maxW, maxLines) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const t = cur ? cur + " " + w : w;
      if (!cur || sw(t, font, size) <= maxW) cur = t;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    if (maxLines && lines.length > maxLines) {
      const keep = lines.slice(0, maxLines);
      keep[maxLines - 1] = ellipsize(lines.slice(maxLines - 1).join(" "), font, size, maxW);
      return keep;
    }
    return lines;
  }

  /**
   * Notes under the time tables (italic, 7.2 pt). A **bold** span in the text (a headsign) is set in bold.
   * Plain notes come back as strings; notes with bold come back as lines of words {t, b, glue}
   * (glue: no space before the word, e.g. the full stop after a bold headsign).
   */
  const NOTE_FS = 7.2;
  function wrapNote(text, maxW, maxLines) {
    if (!/\*\*/.test(text)) return wrapText(text, "F-Ital", NOTE_FS, maxW, maxLines);
    const words = [];
    let spaceBefore = true; // the text so far ended in a space (or has not started)
    String(text)
      .split("**")
      .forEach((part, i) => {
        const toks = part.split(/\s+/).filter(Boolean);
        toks.forEach((t, k) => words.push({ t, b: i % 2 === 1, glue: k === 0 && !spaceBefore && !/^\s/.test(part) }));
        if (part) spaceBefore = /\s$/.test(part);
      });
    const space = sw(" ", "F-Ital", NOTE_FS);
    const widthOf = (ws) => ws.reduce((s, w, k) => s + sw(w.t, w.b ? "F-Bold" : "F-Ital", NOTE_FS) + (k && !w.glue ? space : 0), 0);
    const lines = [];
    let cur = [];
    for (const w of words) {
      if (!cur.length || widthOf(cur.concat(w)) <= maxW) cur.push(w);
      else {
        // a glued word (the full stop) never starts a line: it takes the word before it along
        const carry = w.glue && cur.length > 1 ? [cur.pop()] : [];
        lines.push(cur);
        cur = carry.concat(w);
      }
    }
    if (cur.length) lines.push(cur);
    const flat = (ws) => ws.reduce((s, w, k) => s + (k && !w.glue ? " " : "") + w.t, "");
    if (maxLines && lines.length > maxLines) {
      const keep = lines.slice(0, maxLines);
      keep[maxLines - 1] = ellipsize(lines.slice(maxLines - 1).map(flat).join(" "), "F-Ital", NOTE_FS, maxW);
      return keep;
    }
    return lines;
  }

  function drawNoteWords(d, x, y, words) {
    const space = sw(" ", "F-Ital", NOTE_FS);
    words.forEach((w, k) => {
      const font = w.b ? "F-Bold" : "F-Ital";
      if (k && !w.glue) x += space;
      d.text(x, y, w.t, font, NOTE_FS, DGREY);
      x += sw(w.t, font, NOTE_FS);
    });
  }

  /** Stop names: when a name must wrap, break right after "at" ("Junction at / Park And Ride")
   *  instead of mid-way through the cross street, as long as that costs no extra lines. */
  function wrapName(text, font, size, maxW, maxLines) {
    const plain = wrapText(text, font, size, maxW, maxLines);
    if (plain.length < 2) return plain;
    const words = String(text).split(/\s+/).filter(Boolean);
    // try each "at" (first one first), keeping the first break that fits
    for (let i = 1; i < words.length - 1; i++) {
      if (!/^at$/i.test(words[i])) continue;
      const head = words.slice(0, i + 1).join(" ");
      if (sw(head, font, size) > maxW) continue;
      const rest = wrapText(words.slice(i + 1).join(" "), font, size, maxW);
      const cand = [head, ...rest];
      if (cand.length <= plain.length) return maxLines && cand.length > maxLines ? plain : cand;
    }
    return plain;
  }

  function ellipsize(text, font, size, maxW) {
    let t = String(text);
    if (sw(t, font, size) <= maxW) return t;
    while (t.length > 1 && sw(t + "\u2026", font, size) > maxW) t = t.slice(0, -1);
    return t.replace(/\s+$/, "") + "\u2026";
  }

  // ------------------------------------------------------------ colors
  function hexToRgb(hex) {
    const h = String(hex || NAVY).replace("#", "");
    const v = h.length === 3 ? h.replace(/./g, "$&$&") : h.padEnd(6, "0");
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
  }
  function rgbToHex(r, g, b) {
    return "#" + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("");
  }
  /** Light tint of a route color: `a` is the share of the route color (0..1). */
  function tint(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return rgbToHex(255 - (255 - r) * a, 255 - (255 - g) * a, 255 - (255 - b) * a);
  }

  function norm(hex) {
    return String(hex || "").toLowerCase();
  }

  // ------------------------------------------------------------ SVG writer
  const FONT_CLASS = { "F-Reg": "fr", "F-Med": "fm", "F-Semi": "fs", "F-Bold": "fb", "F-Ital": "fi", LED: "led" };
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const n2 = (v) => Math.round(v * 100) / 100;

  class Doc {
    constructor(w, h) {
      this.w = w;
      this.h = h;
      this.out = [];
    }
    Y(y) {
      return n2(this.h - y);
    }
    attrs(o) {
      let s = "";
      s += ` fill="${o.fill || "none"}"`;
      if (o.stroke) s += ` stroke="${o.stroke}" stroke-width="${o.sw == null ? 1 : o.sw}"`;
      if (o.cap) s += ` stroke-linecap="${o.cap}"`;
      if (o.dash) s += ` stroke-dasharray="${o.dash}"`;
      return s;
    }
    rect(x, y, w, h, o = {}) {
      const r = o.r ? ` rx="${o.r}"` : "";
      const e = o.e ? ` data-e="${esc(o.e)}"` : "";
      this.out.push(`<rect x="${n2(x)}" y="${this.Y(y + h)}" width="${n2(w)}" height="${n2(h)}"${r}${this.attrs(o)}${e}/>`);
    }
    circle(cx, cy, r, o = {}) {
      this.out.push(`<circle cx="${n2(cx)}" cy="${this.Y(cy)}" r="${n2(r)}"${this.attrs(o)}/>`);
    }
    line(x1, y1, x2, y2, o = {}) {
      this.out.push(
        `<line x1="${n2(x1)}" y1="${this.Y(y1)}" x2="${n2(x2)}" y2="${this.Y(y2)}"${this.attrs({ ...o, fill: "none" })}/>`
      );
    }
    /** cmds: ["M",x,y] ["L",x,y] ["C",x1,y1,x2,y2,x,y] ["Z"], in page coordinates */
    path(cmds, o = {}) {
      let d = "";
      for (const c of cmds) {
        d += c[0];
        for (let i = 1; i < c.length; i += 2) d += `${n2(c[i])} ${this.Y(c[i + 1])} `;
      }
      this.out.push(`<path d="${d.trim()}"${this.attrs(o)}/>`);
    }
    text(x, y, str, font, size, fill, o = {}) {
      if (str === "" || str == null) return;
      const anchor = o.anchor ? ` text-anchor="${o.anchor}"` : "";
      const sp = o.spacing ? ` letter-spacing="${o.spacing}"` : "";
      const e = o.e ? ` data-e="${esc(o.e)}"` : "";
      this.out.push(
        `<text class="${FONT_CLASS[font]}" x="${n2(x)}" y="${this.Y(y)}" font-size="${size}" fill="${fill}"${anchor}${sp}${e}>${esc(str)}</text>`
      );
    }
    raw(s) {
      this.out.push(s);
    }
  }

  // ------------------------------------------------------------ primitives
  const NEAR_DASH = "2.1 1.15";
  // transfer squares (and the D tile beside a name) grow with the stop names, see setNameScale()
  const xbFs = () => 7.6 * NAME_K;
  const xbH = () => 10.5 * NAME_K;
  const xbMin = () => 11.5 * NAME_K;
  const xbW = (label) => badgeW(label, xbFs(), xbMin());
  const badgeW = (label, fs = 7.6, minW = 11.5) => Math.max(sw(label, "F-Bold", fs) + 4.4, minW);

  function badge(d, x, y, r, h = 10.5, fs = 7.6, minW = 11.5) {
    const label = r.n;
    const w = badgeW(label, fs, minW);
    // plain-transfers mode: a route that is not at this stop (a near one) is a white square with a
    // dashed outline and lettering in the route's colour (black in black and white)
    if (r.near) {
      const nc = BWM ? BLACK : r.c;
      d.rect(x, y - h / 2, w, h, { fill: WHITE, stroke: nc, sw: 1, dash: NEAR_DASH });
      d.text(x + w / 2, y - fs * 0.35, label, "F-Bold", fs, nc, { anchor: "middle" });
      return x + w + 1.8;
    }
    d.rect(x, y - h / 2, w, h, { fill: r.c });
    d.text(x + w / 2, y - fs * 0.35, label, "F-Bold", fs, r.t || WHITE, { anchor: "middle" });
    return x + w + 1.8;
  }

  function walker(d, x, y, s, col) {
    const k = s / 16;
    const top = d.Y(y + s);
    d.raw(
      `<g transform="translate(${n2(x)} ${top}) scale(${n2(k * 1000) / 1000})" fill="${col}">` +
        WALK_PATHS.map((p) => `<path d="${p}"/>`).join("") +
        "</g>"
    );
  }

  function ledChip(d, x, y, text, h = 11, fs = 6.2, track = 0.55) {
    const w = ledWidth(text, fs, track);
    d.rect(x, y - h / 2, w, h, { fill: LED_BG, r: 2 });
    d.text(x + 4, y - fs * 0.34, text, "LED", fs, AMBER, { spacing: track });
    return x + w;
  }

  function triangleRight(d, x, y, h, col) {
    d.path([["M", x, y - h / 2], ["L", x, y + h / 2], ["L", x + h * 0.9, y], ["Z"]], { fill: col });
  }

  // Walking distances read "200 ft" unless a poster sets cfg.walkUnit (for example "m").
  let WALK_UNIT = "ft";
  function setWalkUnit(unit) {
    const s = unit == null ? "" : String(unit).trim();
    WALK_UNIT = s || "ft";
  }
  function walkText(n) {
    return `${n} ${WALK_UNIT}`;
  }

  // Transfer row layout: groups of route badges, "+" between groups, and a
  // walking distance after groups that are not at this stop. Wraps lines.
  function groupWidth(g) {
    let w = 0;
    for (const r of g.routes) w += xbW(r.n) + 1.8;
    if (g.walk) w += 11.2 + sw(walkText(g.walk), "F-Reg", 6.6) + 3;
    return w;
  }

  /**
   * Lines of transfer badges. A badge may end a little past the column's nominal right edge
   * (the gutter between a diagram column and what is next to it is empty there); a lone badge
   * that would be left on a line of its own gets a bit more room. Nearby routes (plain mode) that
   * still do not fit on the first line:
   *  1. fold under the first nearby route, when the whole block then takes two lines at most;
   *  2. or, when that is all it takes, run a bit further past the column's right edge;
   *  3. otherwise start under the routes at the stop (the full width), as the lines wrap.
   */
  const XFER_SLACK = 8; // past xmax, for any badge
  const XFER_ORPHAN = 14; // ... for a badge that would otherwise sit alone on a new line (with the badges packed a little closer)
  function layoutTransfers(groups, x0, xmax) {
    const run = (fold, slack, tight) => layoutTransfersWith(groups, x0, xmax + slack, fold, tight);
    const lone = (r) => {
      const last = r.lines[r.lines.length - 1];
      return r.lines.length > 1 && last.filter((it) => it.t === "badge").length === 1;
    };
    const pick = (fold) => {
      const r = run(fold, XFER_SLACK);
      if (!lone(r)) return r;
      for (const [slack, tight] of [[10, false], [XFER_ORPHAN, true]]) {
        const r2 = run(fold, slack, tight);
        if (r2.lines.length < r.lines.length) return r2;
      }
      return r;
    };
    const hasNear = groups.some((g) => g.routes.some((r) => r.near));
    if (!hasNear) return pick(false);
    const res = pick(true);
    if (res.lines.length <= 2) return res;
    const over = run(true, 10);
    if (over.lines.length <= 2) return over;
    return pick(false);
  }

  function layoutTransfersWith(groups, x0, xmax, foldNear, tight) {
    const lines = [[]];
    let x = x0;
    const cur = () => lines[lines.length - 1];
    let nearX = -1; // where the first nearby route sits: nearby routes that wrap line up under it
    const wrap = () => {
      lines.push([]);
      x = x0;
    };
    groups.forEach((g, gi) => {
      const gw = groupWidth(g);
      const plus = gi > 0 ? 8.5 : 0;
      if (gi > 0 && x > x0 && x + plus + gw > xmax) wrap();
      if (gi > 0) {
        cur().push({ t: "plus", x });
        x += plus;
      }
      g.routes.forEach((r, ri) => {
        const bw = xbW(r.n) + (tight ? 1.2 : 1.8) + (r.near ? (tight ? 0.8 : 1.2) : 0);
        const last = ri === g.routes.length - 1;
        // what has to fit is the badge itself (the little space after it is not needed at the line's end)
        const need = xbW(r.n) + (last && g.walk ? 1.8 + 11.2 + sw(walkText(g.walk), "F-Reg", 6.6) + 3 : 0);
        const gap = r.gap && x > x0 ? (tight ? 3.5 : 5) : 0; // plain mode: space between at-stop and nearby routes
        if (x > x0 && x + gap + need > xmax) {
          wrap();
          // nearby routes fold under their fellow nearby routes, not under the ones at the stop
          if (foldNear && r.near && nearX > x0 && nearX + need <= xmax) x = nearX;
        } else x += gap;
        if (r.near && nearX < 0) nearX = x;
        cur().push({ t: "badge", x, r });
        x += bw;
      });
      if (g.walk) {
        cur().push({ t: "walk", x, ft: g.walk });
        x += 11.2 + sw(walkText(g.walk), "F-Reg", 6.6) + 3;
      }
    });
    return { lines, endX: x, tight: !!tight };
  }

  function drawTransferLine(d, items, y) {
    for (const it of items) {
      if (it.t === "plus") {
        d.text(it.x + 0.5, y - 2.8 * NAME_K, "+", "F-Bold", 8 * NAME_K, DGREY);
      } else if (it.t === "badge") {
        badge(d, it.x, y, it.r, xbH(), xbFs(), xbMin());
      } else {
        walker(d, it.x + 0.6, y - 4.9, 9.8, DGREY);
        d.text(it.x + 11.2, y - 2.3, walkText(it.ft), "F-Reg", 6.6, DGREY);
      }
    }
  }

  // ------------------------------------------------------------ time labels
  const isRoll = (h) => h >= 24 || h < 4;
  function fmtTime(h, m) {
    const h24 = ((h % 24) + 24) % 24;
    return { label: `${h24 % 12 || 12}:${String(m).padStart(2, "0")}`, pm: h24 >= 12 && !isRoll(h), roll: isRoll(h) };
  }

  // ------------------------------------------------------------ item measuring
  let NAME_FS = 10;
  let NAME_PITCH = 11.5;
  // Edit mode: the user's own size factors (1 = as designed), set by render() from opts.edits.sizes
  const USER = { names: 1, minutes: 1, times: 1, title: 1 };
  function setUserSizes(sz) {
    for (const k of Object.keys(USER)) {
      const v = sz && Number(sz[k]);
      USER[k] = v > 0.3 && v < 3 ? v : 1;
    }
  }
  let NAME_K = 1; // stop names grow by this factor on a stretched poster, see plan()
  function setNameScale(k) {
    NAME_K = Math.round((k || 1) * USER.names * 1000) / 1000;
    NAME_FS = 10 * NAME_K;
    NAME_PITCH = 11.5 * NAME_K;
    XFER_PITCH = 12.5 * NAME_K;
  }
  let XFER_PITCH = 12.5;
  const ID_FS = 6.5; // stop number text
  const ALT_ID_FS = 5.9; // ... for an "or ..." stop
  const ALSO_GAP = 3.2; // extra space between a boxed terminus and its "or ..." stop

  /**
   * Work out what one stop needs: wrapped name lines, transfer lines, LED
   * chips, notes, and how far below the dot the content reaches. All x values
   * are relative to the column.
   */
  function measureItem(it, isFinal) {
    const lane = it.lane ? SPUR_REL : LINE_REL;
    const nx = lane + 14;
    const xmax = COL_W - 2;
    const font = isFinal && !it.lane ? "F-Bold" : "F-Semi";
    const idTxt = it.noId ? "" : `#${it.id}`;
    let idW = it.noId ? 0 : sw(idTxt, "F-Reg", ID_FS) + 3;
    if (it.marker) idW += 11;

    // a tile (the D on a 75/D poster) left of the name for stops only that route serves
    const tags = it.tags && it.tags.length ? it.tags : null;
    const tagW = tags ? tags.reduce((s, t) => s + xbW(t.n) + 1.8, 0) + 2.6 : 0;
    const nxn = nx + tagW; // where the name starts

    let fs = NAME_FS;
    let lines = wrapName(it.name, font, fs, xmax - nxn - idW);
    while ((lines.length > 2 || lines.some((l) => sw(l, font, fs) > xmax - nxn - idW)) && fs > 8.5) {
      fs -= 0.5;
      lines = wrapName(it.name, font, fs, xmax - nxn - idW);
    }
    if (lines.length > 3) lines = wrapName(it.name, font, fs, xmax - nxn - idW, 3);
    // A name that fits on one line by itself but not beside its stop number stays on one line
    // (a wrapped name makes a tall, narrow black box at a terminus); the number then goes
    // below it, flush left with the name block.
    let idBelow = false;
    if (lines.length > 1) {
      const room = xmax - nxn - 1;
      let f1 = NAME_FS;
      while (sw(it.name, font, f1) > room && f1 > 9) f1 -= 0.5;
      if (sw(it.name, font, f1) <= room) {
        lines = [it.name];
        fs = f1;
        idBelow = sw(it.name, font, f1) + idW > room;
      }
    }
    if (!idBelow) lines = lines.map((l) => ellipsize(l, font, fs, xmax - nxn - (l === lines[lines.length - 1] ? idW : 0)));

    const also = [];
    for (const a of it.also || []) {
      // wraps onto a second line rather than being cut off; the id follows the last line
      const room = xmax - nx - (it.noId ? 0 : sw(`#${a.id}`, "F-Reg", ALT_ID_FS) + 3);
      let af = 8.6;
      while (sw(`or ${a.name}`, "F-Semi", af) > room && af > 7.8) af -= 0.2;
      const ls = wrapName(`or ${a.name}`, "F-Semi", af, room, 2);
      ls.forEach((text, li) => also.push({ text, fs: af, id: li === ls.length - 1 && !it.noId ? a.id : null }));
    }
    // when trips end at the other stop: small italic lines right under it (3/4 line each)
    let baseLines = lines.length + also.length;
    if (also.length && it.alsoWhen) {
      for (const l of wrapText(it.alsoWhen, "F-Ital", 7, xmax - nx, 2)) {
        also.push({ text: l, sub: true });
        baseLines += 0.72;
      }
    }

    // transfers, then chips (x positions only; heights are worked out below)
    const xf = it.groups && it.groups.length ? layoutTransfers(it.groups, nx, xmax) : null;
    const L = { lane, nx, nxn, tags, font, fs, lines, also, idTxt, xf, chips: [], noteLines: [], idBelow, idStep: 0, idExtra: 0 };
    const used = xf ? xf.lines.length : 0; // lines used below the name
    let curLine = xf ? used - 1 : -1; // transfer line index the chips continue on
    let cx = xf ? xf.endX : nx - 6;
    for (const sign of it.chips || []) {
      const cw = ledWidth(sign);
      if (curLine < 0 || cx + 6 + cw > xmax) {
        curLine += 1;
        cx = nx - 6;
      }
      L.chips.push({ sign, x: cx + 6, line: curLine, w: cw });
      cx = cx + 6 + cw;
    }

    // Stop number below the name: flush left with the name block, on a small line of its own.
    const nameW = Math.max(...lines.map((l) => sw(l, font, fs)));
    const boxed = !!it.terminal;
    if (idBelow) {
      L.idX = nx;
      L.idShared = false;
      L.idStep = boxed ? 11.8 : 7.8; // baseline distance from the name's
      L.idExtra = L.idStep - 2.6;
    }

    // an "or ..." stop under a black terminus box needs a little air, unless the number's line
    // already sits between them
    L.alsoGap = also.length && !L.idExtra ? ALSO_GAP : 0;
    const nameLines = baseLines + L.idExtra / NAME_PITCH + L.alsoGap / NAME_PITCH;
    L.nameLines = nameLines;
    // Larger names (stretched posters) reach lower below their baseline (a terminus's black box
    // most of all), and the larger squares are taller: the first transfer line moves down by both.
    const nameDrop = 0.26 * (NAME_FS - 10) + (it.terminal && NAME_K > 1 ? 1 : 0);
    const baseLow = 9 + nameDrop;
    let bottom = baseLow + NAME_PITCH * (nameLines - 1);
    const yOff = 15 + nameDrop + 5.25 * (NAME_K - 1) + NAME_PITCH * (nameLines - 1); // center of the first transfer/chip line
    if (xf) bottom = yOff + XFER_PITCH * (used - 1) + 5.4 * NAME_K;
    for (const ch of L.chips) bottom = Math.max(bottom, yOff + XFER_PITCH * ch.line + 5.9);
    L.yOff = yOff;
    L.termLines = [];
    if (it.endNote) {
      // "(Trips to X end here)" in place of the headboard sign
      L.termLines = wrapSegs(it.endNote, 7, xmax - nx);
      const first = Math.max(bottom, baseLow + NAME_PITCH * (nameLines - 1)) + 6.5;
      L.termY = first + 3.8;
      bottom = first + L.termLines.length * 8.6;
    }
    if (it.note) {
      L.noteLines = wrapText(it.note, "F-Ital", 6.6, xmax - nx, 3);
      const first = Math.max(bottom, baseLow + NAME_PITCH * (nameLines - 1)) + 3;
      L.noteY = first + 3.8;
      bottom = first + L.noteLines.length * 8.6;
    }
    L.bottom = bottom;
    L.need = Math.max(24, bottom + 15.7);
    L.minNeed = L.need - 7;
    return L;
  }

  // ------------------------------------------------------------ header
  function headerLayout(cfg, W) {
    const n = cfg.routes.length;
    const hasQr = !!(cfg.qr && cfg.qr.bits);
    const qx = W - M - (hasQr ? 62 : 0);
    const tiles = [];
    let right;
    const tileFs = (label, w, h, max) => {
      let f = max;
      while (sw(label, "F-Bold", f) > w - 10 && f > 9) f -= 1;
      return f;
    };
    if (n <= 3) {
      const w = Math.min(82, (196 - 6 * (n - 1)) / n);
      for (let i = 0; i < n; i++) {
        const t = cfg.routes[i];
        tiles.push({ t, x: M + i * (w + 6), y: 0, w, h: 58, fs: tileFs(t.label, w, 58, 42), r: 9 });
      }
      right = M + n * w + (n - 1) * 6;
    } else {
      const perRow = Math.ceil(n / 2);
      const w = Math.min(56, (196 - 5 * (perRow - 1)) / perRow);
      cfg.routes.forEach((t, i) => {
        const row = Math.floor(i / perRow);
        const col = i % perRow;
        tiles.push({ t, x: M + col * (w + 5), y: row * 31, w, h: 27, fs: tileFs(t.label, w, 27, 21), r: 5 });
      });
      right = M + perRow * w + (perRow - 1) * 5;
    }
    const dx = right + 12;
    const textX = dx + 24;
    // With a QR code, stop 14 pt short of it. Without one, the title may run to the right margin.
    const maxW = (hasQr ? qx - 14 : W - M) - textX;
    // Header carets run from the destination that goes farthest to the nearest
    // (ties keep the busiest first).
    const sorted = cfg.dests
      .filter((x) => x.title)
      .map((x, i) => ({ x, i }))
      .sort((a, b) => (b.x.reach == null ? -1 : b.x.reach) - (a.x.reach == null ? -1 : a.x.reach) || a.i - b.i)
      .map((o) => o.x);
    // One caret per destination name (bands are split by route, titles repeat),
    // and "X via Y" is dropped when plain "X" is also listed.
    // Exception: a one-off plain "X" (a lone Eagle Heights run) does not replace the
    // "X via Y" that most trips use; the one-off caret is dropped instead.
    const tripsOf = new Map();
    for (const x of sorted) tripsOf.set(x.title.toLowerCase(), Math.max(tripsOf.get(x.title.toLowerCase()) || 0, x.trips || 0));
    const names = new Set(sorted.map((x) => x.title.toLowerCase()));
    const minorOf = (t) => {
      // t is a plain name; is it a minor one-off next to some "t via ..." destination?
      const mine = tripsOf.get(t) || 0;
      return mine <= 2 && [...names].some((o) => o.startsWith(t + " via ") && mine * 6 <= (tripsOf.get(o) || 0));
    };
    const seenTitles = new Set();
    const dests = sorted.filter((x) => {
      const t = x.title.toLowerCase();
      const viaOfOther = [...names].some((o) => o !== t && t.startsWith(o + " via ") && !minorOf(o));
      if (viaOfOther || minorOf(t) || seenTitles.has(t)) return false;
      seenTitles.add(t);
      return true;
    });
    const main = dests[0] ? dests[0].title : cfg.stopName;
    const extras = dests.slice(1).map((x) => x.title);
    return { tiles, dx, textX, maxW, main, extras, qx };
  }

  function drawHeader(d, cfg, W, HB, RC) {
    const hl = headerLayout(cfg, W);
    for (const tl of hl.tiles) {
      d.rect(tl.x, HB + (tl.h === 27 ? 31 - tl.y : 0), tl.w, tl.h, { fill: BWM ? BW_TILE : tl.t.color, r: tl.r });
      const by = HB + (tl.h === 27 ? 31 - tl.y : 0);
      d.text(tl.x + tl.w / 2, by + tl.h / 2 - tl.fs * 0.35, tl.t.label, "F-Bold", tl.fs, tl.t.textColor || WHITE, {
        anchor: "middle",
      });
    }
    // extras: one per line (up to 3), otherwise packed into two lines
    let lines = [];
    const k = hl.extras.length;
    if (k <= 3) lines = hl.extras.slice();
    else {
      const sep = "  \u00B7  ";
      let cur = "";
      let shown = 0;
      for (let i = 0; i < k; i++) {
        const t = cur ? cur + sep + hl.extras[i] : hl.extras[i];
        if (!cur || sw(t, "F-Semi", 11.5) <= hl.maxW) {
          cur = t;
          shown = i + 1;
        } else {
          lines.push(cur);
          cur = hl.extras[i];
          shown = i + 1;
          if (lines.length === 2) {
            cur = "";
            shown = i;
            break;
          }
        }
      }
      if (cur && lines.length < 2) lines.push(cur);
      if (shown < k) lines[lines.length - 1] = ellipsize(lines[lines.length - 1] + `  \u00B7  +${k - shown} more`, "F-Semi", 11.5, hl.maxW);
    }
    lines = lines.slice(0, 3);
    const nl = lines.length;
    const xf = nl >= 3 ? 10.5 : nl === 2 ? 12 : 13;
    const pitch = nl >= 3 ? 11.6 : nl === 2 ? 15.5 : 0;

    // main title
    let titleFs = (nl === 0 ? 29 : nl === 1 ? 29 : nl === 2 ? 26 : 20) * USER.title; // edit mode may resize it; it still shrinks to fit
    const minFs = Math.min(nl === 0 ? 20 : 17, titleFs);
    let tl = [hl.main];
    while (sw(hl.main, "F-Bold", titleFs) > hl.maxW && titleFs > minFs) titleFs -= 0.5;
    if (sw(hl.main, "F-Bold", titleFs) > hl.maxW) {
      if (nl === 0) {
        // two-line title
        let f = 24 * USER.title;
        tl = wrapText(hl.main, "F-Bold", f, hl.maxW);
        while (tl.length > 2 && f > 14) {
          f -= 0.5;
          tl = wrapText(hl.main, "F-Bold", f, hl.maxW);
        }
        titleFs = f;
      }
      tl = tl.map((x) => ellipsize(x, "F-Bold", titleFs, hl.maxW));
    }
    let baseY;
    if (nl === 0) baseY = HB + 29 - titleFs * 0.35;
    else baseY = nl === 1 ? HB + 32 : nl === 2 ? HB + 37 : HB + 41.5;
    triangleRight(d, hl.dx, nl === 0 ? HB + 29 : nl >= 3 ? HB + 47.5 : HB + 40 + (nl === 1 ? 0 : 3), nl >= 3 ? 18 : 20, BLACK);
    if (tl.length === 2) {
      d.text(hl.textX, HB + 36, tl[0], "F-Bold", titleFs, BLACK);
      d.text(hl.textX, HB + 36 - titleFs * 1.08, tl[1], "F-Bold", titleFs, BLACK);
    } else {
      d.text(hl.textX, baseY, tl[0], "F-Bold", titleFs, BLACK);
    }
    lines.forEach((txt, i) => {
      const y = HB + (nl >= 3 ? 4.5 : 5.5) + (nl - 1 - i) * pitch;
      triangleRight(d, hl.dx + 3, y + (nl >= 3 ? 3.7 : 4.5), nl >= 3 ? 9 : 10, DGREY);
      d.text(hl.textX, y, ellipsize(txt, "F-Semi", xf, hl.maxW), "F-Semi", xf, "#222222");
    });
    return hl;
  }

  // ------------------------------------------------------------ QR
  function drawQr(d, cfg, hl, HB, logo) {
    if (!cfg.qr || !cfg.qr.bits) return;
    const bits = cfg.qr.bits;
    const n = Math.round(Math.sqrt(bits.length));
    const dim = n + 2;
    const qs = 62;
    const x = hl.qx;
    const y = HB - 2;
    let path = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (bits[r * n + c] === "1") path += `M${c + 1} ${r + 1}h1v1h-1z`;
    }
    const k = qs / dim;
    const top = d.Y(y + qs);
    let g = `<g transform="translate(${n2(x)} ${top}) scale(${Math.round(k * 10000) / 10000})" shape-rendering="crispEdges">`;
    g += `<rect width="${dim}" height="${dim}" fill="#fff"/><path d="${path}" fill="${INK}"/>`;
    if (logo) {
      // black and white: the mark is run through a grey-scale filter (with a little more contrast)
      if (BWM) {
        g +=
          '<defs><filter id="bkkGray" color-interpolation-filters="sRGB">' +
          '<feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0"/>' +
          '<feComponentTransfer><feFuncR type="linear" slope="1.35" intercept="-0.18"/><feFuncG type="linear" slope="1.35" intercept="-0.18"/>' +
          '<feFuncB type="linear" slope="1.35" intercept="-0.18"/></feComponentTransfer></filter></defs>';
      }
      const lw = dim * 0.28;
      const o = (dim - lw) / 2;
      g += `<circle cx="${dim / 2}" cy="${dim / 2}" r="${n2(lw * 0.56)}" fill="#fff"/><image href="${logo}" x="${n2(o)}" y="${n2(o)}" width="${n2(lw)}" height="${n2(lw)}"${BWM ? ' filter="url(#bkkGray)"' : ""}/>`;
    }
    g += "</g>";
    d.raw(g);
    const cap = cfg.qr && cfg.qr.caption != null ? String(cfg.qr.caption) : "VIEW LIVE DEPARTURES";
    if (!cap.trim()) return;
    let cfs = 4.8;
    while (sw(cap, "F-Bold", cfs) > qs + 4 && cfs > 3.6) cfs -= 0.1; // stays within the code's width
    d.text(x + qs / 2, HB - 10, cap, "F-Bold", cfs, INK, { anchor: "middle" });
  }

  // ------------------------------------------------------------ time tables
  const BAND_H = 26;
  const BAND_GAP = 6;
  const ASTERISKS = ["*", "\u00a7"];
  const DAY_H = 23;
  const BGAP = 8;
  const DGAP = 16;
  let TCOL_PITCH = RW + 16;

  function legendHeight(cfg) {
    return (
      (cfg.plainTransfers ? 76 : 98) +
      17 * (cfg.markers ? cfg.markers.length : 0) +
      (cfg.uwKey ? uwPitch(cfg) : 0) +
      17 * extraLegendLines(cfg).length
    );
  }

  function noteLinesFor(dest) {
    const out = [];
    for (const n of dest.notes || []) for (const l of wrapNote(n, RW - 2, 3)) out.push(l);
    return out;
  }

  const blockH = (b, cols, bh, gap) => {
    const rws = Math.ceil(b.times.length / cols) || 1;
    return DAY_H + rws * bh + (rws - 1) * gap;
  };

  /**
   * Flow destination bands, day blocks and the legend into `tcols` table
   * columns. A block is never split; when a destination continues in the
   * next column its band is drawn again. Returns null if it does not fit.
   */
  function flowTables(cfg, tcols, cols, bh, gap, avail, legH) {
    const dests = cfg.dests.filter((x) => x.blocks.length);
    const units = [];
    dests.forEach((dest, di) => {
      dest.blocks.forEach((b, bi) => {
        const last = bi === dest.blocks.length - 1;
        // notes under a block: its own (asterisk) notes, then the destination's after the last one
        const own = [];
        for (const n of b.notes || []) for (const l of wrapNote(n, RW - 2, 2)) own.push(l);
        const lines = own.concat(last ? noteLinesFor(dest) : []);
        const nl = lines.length;
        units.push({
          kind: bi === 0 ? "head" : "block",
          dest,
          block: b,
          notes: nl ? lines : null,
          h: blockH(b, cols, bh, gap) + (nl ? 4 + nl * 8.8 : 0),
          newDest: bi === 0 && di > 0,
        });
      });
    });
    units.push({ kind: "legend", h: legH });
    const heightOf = (u) => u.h + (u.kind === "head" ? BAND_H + BAND_GAP : 0);

    const attempt = (soft) => {
      const out = [{ units: [], h: 0 }];
      for (const u of units) {
        let col = out[out.length - 1];
        const limit = u.kind === "legend" ? avail : Math.min(soft, avail);
        let gapBefore = 0;
        const needGap = () => {
          if (!col.units.length) return 0;
          if (u.kind === "legend") return 12;
          return u.newDest ? DGAP : u.kind === "block" ? BGAP : 0;
        };
        let hu = heightOf(u);
        gapBefore = needGap();
        if (col.h + gapBefore + hu > limit && col.units.length) {
          if (out.length >= tcols) return null;
          out.push({ units: [], h: 0 });
          col = out[out.length - 1];
          gapBefore = 0;
        }
        let repeat = false;
        if (u.kind === "block" && !col.units.length) {
          repeat = true;
          hu += BAND_H + BAND_GAP;
        }
        if (col.h + gapBefore + hu > avail) return null;
        col.units.push({ ...u, gapBefore, repeat });
        col.h += gapBefore + hu;
      }
      return out;
    };
    let total = 0;
    for (const u of units) total += heightOf(u) + 10;
    for (let soft = total / tcols; soft <= avail + 10; soft += 10) {
      const r = attempt(soft);
      if (r) return r;
    }
    return null;
  }

  function fitTables(cfg, avail, minFs, tcols) {
    const dests = cfg.dests.filter((x) => x.blocks.length);
    const legH = legendHeight(cfg) + 12;
    if (!dests.length) {
      const columns = flowTables(cfg, 1, 5, 35, 6, avail, legH);
      return columns ? { cols: 5, fs: 17, gap: 6, bw: (RW - 24) / 5, bh: 35, columns } : null;
    }
    let best = null;
    for (const cols of [5, 6, 7, 8]) {
      for (let f2 = 34; f2 >= minFs * 2; f2--) {
        const fsz = f2 / 2;
        const gap = fsz >= 16 ? 6 : fsz >= 13 ? 4 : 3;
        const bw = (RW - (cols - 1) * gap) / cols;
        const labelW = sw(cfg.uwKey ? "(12:39)" : "12:39", "F-Bold", fsz);
        if (labelW + 9 > bw) continue;
        const bh = Math.round(fsz * 2);
        const columns = flowTables(cfg, tcols, cols, bh, gap, avail, legH);
        if (columns) {
          const cand = [fsz - 0.5 * (cols - 5), -cols];
          if (!best || cand[0] > best.cand[0] || (cand[0] === best.cand[0] && cand[1] > best.cand[1])) {
            best = { cand, cols, fs: fsz, gap, bw, bh };
          }
          break;
        }
      }
    }
    if (!best) return null;
    let { cols, fs, gap, bw, bh } = best;
    let columns = flowTables(cfg, tcols, cols, bh, gap, avail, legH);
    while (bh < fs * 2.4) {
      const more = flowTables(cfg, tcols, cols, bh + 1, gap, avail, legH);
      if (!more) break;
      bh += 1;
      columns = more;
    }
    // With the boxes settled, the times take the largest size that fits them: the widest time
    // ("12:39", bold for PM) with a little air to either side, and a box height of 1.8x the type size.
    for (let f2 = 40; f2 / 2 > fs; f2--) {
      const f = f2 / 2;
      if (sw(cfg.uwKey ? "(12:39)" : "12:39", "F-Bold", f) + 6.5 <= bw && f * 1.8 <= bh) {
        fs = f;
        break;
      }
    }
    return { cols, fs, gap, bw, bh, columns };
  }

  // ------------------------------------------------------------ diagram planning
  function gapsFor(items, Ls) {
    const gapC = [];
    const gapMin = [];
    for (let i = 0; i < items.length; i++) {
      const spur = items[i + 1] && items[i + 1].spurStart;
      gapC.push(Ls[i].need + (spur ? 12 : 0));
      gapMin.push(Ls[i].minNeed + (spur ? 11 : 0));
    }
    return { gapC, gapMin };
  }

  function allowedBreak(items, i) {
    return i > 0 && !items[i].lane;
  }

  /**
   * Split the stops into `ncols` columns (never inside a side branch).
   * Returns null if they do not fit. tau = 0 packs rows at their tightest
   * spacing, tau = 1 at their comfortable spacing.
   */
  function splitColumns(items, Ls, ncols, firstTop, otherTop, tau) {
    const { gapC, gapMin } = gapsFor(items, Ls);
    const gap = gapC.map((c, i) => gapMin[i] + tau * (c - gapMin[i]));
    const n = items.length;
    const pre = [0];
    for (let i = 0; i < n; i++) pre.push(pre[i] + (i < n - 1 ? gap[i] : 0));
    const top = (c) => (c === 0 ? firstTop : otherTop);
    // room between the first row's dot and the lowest row's dot of a column
    const room = (c, e) => top(c) - (DIAG_BOTTOM + Ls[e].bottom);
    const span = (s, e) => pre[e] - pre[s]; // gaps between rows s..e

    const attempt = (soft) => {
      const cols = [];
      let s = 0;
      for (let c = 0; c < ncols; c++) {
        if (c === ncols - 1 || s >= n) {
          if (s < n) {
            if (span(s, n - 1) > room(c, n - 1)) return null;
            cols.push({ s, e: n - 1 });
          }
          s = n;
          break;
        }
        let e = s;
        while (e + 1 < n && span(s, e + 1) <= Math.min(soft, room(c, e + 1))) e++;
        if (e < n - 1) {
          let b = e + 1;
          while (b > s && !allowedBreak(items, b)) b--;
          if (b <= s) return null;
          e = b - 1;
        }
        if (span(s, e) > room(c, e)) return null;
        cols.push({ s, e });
        s = e + 1;
      }
      return s >= n ? cols : null;
    };

    const total = pre[n];
    let cols = null;
    for (let soft = Math.max(total / ncols, 40); soft <= total + 400 && !cols; soft += 10) cols = attempt(soft);
    if (!cols) return null;
    return cols.map((col, c) => {
      let sc = 0;
      let sm = 0;
      for (let m = col.s; m < col.e; m++) {
        sc += gapC[m];
        sm += gapMin[m];
      }
      return { ...col, A: room(c, col.e), sc, sm };
    });
  }

  /**
   * y of each row of a column. With `stretch` (option "stretchLines") the spare height is shared
   * out evenly between the stops, so the line runs all the way down to the bottom of the page
   * instead of stopping part-way. `stretch` is the most that may be added, as a share of the
   * column's own height: 1 (so at most 2x) on a one-column poster, 1.5 when there are several.
   */
  function placeRows(items, Ls, col, c, firstTop, stretch, seg0) {
    const { gapC, gapMin } = gapsFor(items, Ls);
    const ys = [];
    const { s, e, A, sc, sm } = col;
    let scale = 1;
    let t = 1;
    const STRETCH_MAX = stretch || 0;
    let extra = 0; // added evenly to every gap
    if (A >= sc) {
      scale = sc > 0 ? Math.min(A / sc, 1.08) : 1;
      // in the first column the run from the poster's own stop down to the next stop is a segment
      // like the others, so it takes its share of the stretch too (and is not left looking short)
      // (a poster whose line has only one stop below the stop bar stretches that one segment)
      const segs = col.e - col.s + (c === 0 ? 1 : 0);
      const base = sc + (c === 0 ? seg0 || 0 : 0);
      if (STRETCH_MAX && segs > 0 && base > 0) extra = Math.min(A - sc * scale, STRETCH_MAX * base) / segs;
    } else t = sc - sm > 0 ? Math.max(0, (A - sm) / (sc - sm)) : 0;
    let y = firstTop - (c === 0 ? extra : 0);
    for (let i = s; i <= e; i++) {
      ys.push(y);
      if (i < e) {
        const g = A >= sc ? gapC[i] * scale + extra : gapMin[i] + t * (gapC[i] - gapMin[i]);
        y -= g;
      }
    }
    return ys;
  }

  // ------------------------------------------------------------ planning
  function pageSize(dcols, tcols, H) {
    return { W: M + dcols * COL_PITCH + tcols * TCOL_PITCH - 16 + M, H };
  }

  function stopBar(cfg) {
    const avail = COL_W - (LINE_REL + 14) - 8;
    let fs = 13;
    while (sw(cfg.stopName, "F-Bold", fs) > avail && fs > 10.5) fs -= 0.5;
    if (sw(cfg.stopName, "F-Bold", fs) <= avail) return { fs, lines: [cfg.stopName], h: 40 };
    let f = 11.5;
    let lines = wrapName(cfg.stopName, "F-Bold", f, avail);
    while (lines.length > 2 && f > 9) {
      f -= 0.5;
      lines = wrapName(cfg.stopName, "F-Bold", f, avail);
    }
    lines = lines.slice(0, 2).map((l) => ellipsize(l, "F-Bold", f, avail));
    return { fs: f, lines, h: lines.length > 1 ? 52 : 40 };
  }

  /**
   * Where trips end, the stop gets a note instead of a headboard sign:
   * "(Trips to Junction end here)", with the destination in bold. Always on.
   */
  function withEndNotes(cfg) {
    if (cfg.endNotes) return cfg;
    const nice = (s) =>
      String(s)
        .toLowerCase()
        .replace(/(^|[\s/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
    const items = cfg.items.map((it0) => {
      // the "or ..." terminus is just listed under the stop; when each one is used is not spelled out
      const it = it0.alsoWhen ? { ...it0, alsoWhen: null } : it0;
      if (!it.chips || !it.chips.length) return it;
      const names = it.chipTitles && it.chipTitles.length === it.chips.length ? it.chipTitles : it.chips.map(nice);
      const segs = [{ t: "(Trips to " }];
      names.forEach((n, i) => {
        if (i > 0) segs.push({ t: i === names.length - 1 ? " and " : ", " });
        segs.push({ t: n, b: true });
      });
      segs.push({ t: " end here)" });
      return { ...it, chips: [], endNote: segs };
    });
    return { ...cfg, items, endNotes: true };
  }

  /** Word-wraps italic text that has bold parts: `segs` is [{t, b}]; returns lines of {t, b} words. */
  function wrapSegs(segs, size, maxW) {
    const words = [];
    for (const s of segs) for (const w of String(s.t).split(/\s+/).filter(Boolean)) words.push({ t: w, b: !!s.b });
    const fnt = (w) => (w.b ? "F-Bold" : "F-Ital");
    const space = sw(" ", "F-Ital", size);
    const lines = [];
    let cur = [];
    let curW = 0;
    for (const w of words) {
      const ww = sw(w.t, fnt(w), size);
      if (cur.length && curW + space + ww > maxW) {
        lines.push(cur);
        cur = [];
        curW = 0;
      }
      curW += (cur.length ? space : 0) + ww;
      cur.push(w);
    }
    if (cur.length) lines.push(cur);
    return lines;
  }

  function drawSegs(d, x, y, words, size) {
    const space = sw(" ", "F-Ital", size);
    for (const w of words) {
      const font = w.b ? "F-Bold" : "F-Ital";
      d.text(x, y, w.t, font, size, w.b ? DGREY : GREY);
      x += sw(w.t, font, size) + space;
    }
  }

  /** Pick the smallest page where the diagram and the time boxes both fit. */
  /**
   * Option "plainTransfers": every transfer route is listed once, with no "+"
   * between groups and no walking distances; the key loses its walking row.
   */
  /** Option "bw": every route colour becomes black (white lettering); see setPalette. */
  function withBw(cfg) {
    const black = (r) => ({ ...r, c: BW_XFER, t: WHITE });
    return {
      ...cfg,
      bw: true,
      routes: cfg.routes.map((t) => ({ ...t, color: BLACK, textColor: WHITE })),
      dests: cfg.dests.map((x) => ({ ...x, color: BLACK })),
      items: cfg.items.map((it) =>
        it.groups && it.groups.length ? { ...it, groups: it.groups.map((g) => ({ ...g, routes: g.routes.map(black) })) } : it
      ),
    };
  }

  /** Option "noIds": no stop numbers on the diagram (the current stop keeps its own in the bar). */
  function withNoIds(cfg) {
    return { ...cfg, noIds: true, items: cfg.items.map((it) => ({ ...it, noId: true })) };
  }

  /** Route names in poster order: letters first (A, A2, B, D...), then numbers (2, 38, 80...). */
  function cmpRoute(a, b) {
    const parts = (c) => {
      const raw = String(c || "");
      let m = raw.match(/^([A-Za-z]+)(\d*)$/);
      if (m) return { kind: 0, base: m[1].toUpperCase(), v: m[2] === "" ? 0 : Number(m[2]) };
      m = raw.match(/^(\d+)([A-Za-z]*)$/);
      if (m) return { kind: 1, base: Number(m[1]), v: m[2].toUpperCase() };
      return { kind: 2, base: raw.toUpperCase(), v: 0 };
    };
    const pa = parts(a);
    const pb = parts(b);
    if (pa.kind !== pb.kind) return pa.kind - pb.kind;
    if (pa.base !== pb.base) return pa.kind === 1 ? pa.base - pb.base : String(pa.base).localeCompare(String(pb.base), "en");
    if (pa.v !== pb.v) return typeof pa.v === "number" ? pa.v - pb.v : String(pa.v).localeCompare(String(pb.v), "en");
    return String(a).localeCompare(String(b), "en");
  }

  /**
   * Edit mode (opts.edits, opts.editable): a copy of the poster with the user's own changes applied.
   *   edits.uw    { "dest|block|time": 1 }   trips that run only while UW is in session, drawn as (5:14)
   * Every time gets a key (t[5]) so the page can tell which one was clicked.
   */
  function withEdits(cfg, opts) {
    const ed = opts.edits || {};
    const uw = ed.uw || {};
    let marked = false;
    const dests = cfg.dests.map((dest, j) => ({
      ...dest,
      blocks: dest.blocks.map((b, bi) => ({
        ...b,
        times: b.times.map((t, k) => {
          const key = `${j}|${bi}|${k}`;
          const on = uw[key] ? 1 : 0;
          if (on) marked = true;
          const t2 = t.slice(0, 4);
          t2[4] = on;
          t2[5] = key;
          return t2;
        }),
      })),
    }));
    return { ...cfg, edited: true, dests, uwKey: marked };
  }

  function withOptions(cfg, opts) {
    if ((opts.edits || opts.editable) && !cfg.edited) cfg = withEdits(cfg, opts);
    if (opts.bw && !cfg.bw) cfg = withBw(cfg);
    if (opts.noIds && !cfg.noIds) cfg = withNoIds(cfg);
    if (opts.noSource && !cfg.noSource) cfg = { ...cfg, noSource: true };
    cfg = withEndNotes(cfg);
    if (opts.bandRoutes && !cfg.bandRoutes) cfg = { ...cfg, bandRoutes: true };
    if (opts.stretchLines && !cfg.stretchLines) cfg = { ...cfg, stretchLines: true };
    if (opts.validFromOnly && !cfg.validFromOnly) cfg = { ...cfg, validFromOnly: true };
    if (!opts.plainTransfers || cfg.plainTransfers) return cfg;
    const items = cfg.items.map((it) => {
      if (!it.groups || !it.groups.length) return it;
      const here = new Set();
      for (const g of it.groups) if (!g.walk) for (const r of g.routes) here.add(r.n);
      const seen = new Set();
      const routes = [];
      for (const g of it.groups) {
        for (const r of g.routes) if (!seen.has(r.n)) (seen.add(r.n), routes.push(here.has(r.n) ? r : { ...r, near: true }));
      }
      // routes at the stop first, then the outlined nearby ones with a little space before them
      const atStop = routes.filter((r) => !r.near).sort((a, b) => cmpRoute(a.n, b.n));
      const nearby = routes.filter((r) => r.near).sort((a, b) => cmpRoute(a.n, b.n));
      if (atStop.length && nearby.length) nearby[0] = { ...nearby[0], gap: true };
      routes.length = 0;
      routes.push(...atStop, ...nearby);
      return { ...it, groups: [{ routes }] };
    });
    return { ...cfg, items, plainTransfers: true };
  }

  // Column widths are fixed at their defaults, except when a poster is fitted
  // onto a letter sheet: then the columns are squeezed (or stretched a little)
  // so the page has exactly the shape of the sheet.
  function setGeo(g) {
    COL_W = g ? g.colW : COL_W0;
    RW = g ? g.rw : RW0;
    COL_PITCH = COL_W + 16;
    TCOL_PITCH = RW + 16;
  }

  const FIT_LIMITS = { colMin: 168, colMax: 260, rwMin: 200, rwMax: 340 };
  /** Column widths that fill a page `Wb` wide with nc diagram and tc table columns. */
  function fitGeo(Wb, nc, tc, lim) {
    const sum = Wb - 2 * M + 16 - 16 * (nc + tc); // nc * colW + tc * rw
    const f = sum / (nc * COL_W0 + tc * RW0);
    let colW = COL_W0 * f;
    let rw = RW0 * f;
    if (colW < lim.colMin) {
      colW = lim.colMin;
      rw = (sum - nc * colW) / tc;
    }
    if (rw < lim.rwMin) {
      rw = lim.rwMin;
      colW = (sum - tc * rw) / nc;
    }
    if (colW < lim.colMin - 0.01 || rw < lim.rwMin - 0.01) return null;
    return { colW: Math.min(colW, lim.colMax), rw: Math.min(rw, lim.rwMax) };
  }

  // key entry for times the user marked in edit mode
  const UW_KEY_TEXT = "Trip runs only when UW-Madison is in session";
  const MINUTES_KEY = "Minutes of ride time from this stop";
  const TRANSFER_KEY = "Transfer to other routes at the listed stop";
  const TRANSFER_AT = "Transfer to routes at or";
  const NEAR_WORD = "near";
  const TRANSFER_TAIL = "the listed stop";
  const WALK_KEY = "Walk to nearby transfer opportunity";
  const ONLY_TRIPS = "Only trips towards";
  const uwPitch = (cfg) => (cfg.markers && cfg.markers.length ? 17 : 22);

  /** Optional cfg.legend overrides the key wording. Missing fields keep the Madison text. */
  function leg(cfg, key, fallback) {
    const v = cfg.legend && cfg.legend[key];
    return v != null && v !== "" ? String(v) : fallback;
  }
  function extraLegendLines(cfg) {
    const raw = cfg.legend && cfg.legend.extra;
    if (!raw) return [];
    return String(raw)
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  function legendSamples(cfg) {
    const custom = cfg.legend && cfg.legend.samples;
    if (custom && custom.length) {
      return custom.map((r) => ({
        n: String(r.n),
        c: BWM ? (r.near ? BLACK : BW_XFER) : r.c,
        near: !!r.near,
        gap: !!r.gap,
      }));
    }
    return [
      { n: "A", c: BWM ? BW_XFER : "#EE3325" },
      { n: "B", c: BWM ? BW_XFER : "#80BC00" },
      ...(cfg.plainTransfers
        ? [{ n: "F", c: BWM ? BLACK : NAVY, near: true, gap: true }]
        : [{ n: "F", c: BWM ? BLACK : NAVY }]),
    ];
  }
  function walkSample(cfg) {
    const w = cfg.legend && cfg.legend.walkSample;
    if (!w) return { n: "R", c: BWM ? BLACK : NAVY, ft: 200 };
    return { n: w.n || "R", c: BWM ? BLACK : w.c || NAVY, ft: w.ft == null ? 200 : w.ft };
  }
  function sampleRunWidth(samples) {
    let w = 0;
    for (const r of samples) {
      if (r.gap) w += 4;
      w += badgeW(r.n, 7.8) + 1.8 + (r.near ? 1.2 : 0);
    }
    return w;
  }
  /** Text in the key starts 52 pt in, unless the sample badges need more room. */
  function legendTextIndent(cfg) {
    if (!(cfg.legend && cfg.legend.samples && cfg.legend.samples.length)) return 52;
    return Math.max(52, Math.ceil(sampleRunWidth(legendSamples(cfg)) + 8));
  }

  /** Narrowest table column that still holds the key without overflowing. */
  function legendMinWidth(cfg) {
    const R = 8.4;
    const indent = legendTextIndent(cfg);
    let w = 10 + indent + 36 + 8 + 36 + 10;
    const rows = [10 + indent + sw(leg(cfg, "minutes", MINUTES_KEY), "F-Reg", R) + 10];
    if (cfg.plainTransfers) {
      const a = leg(cfg, "transferAt", TRANSFER_AT);
      const near = leg(cfg, "nearWord", NEAR_WORD);
      const tail = leg(cfg, "transferTail", TRANSFER_TAIL);
      rows.push(10 + indent + sw(a, "F-Reg", R) + 4 + sw(near, "F-Reg", R) + 6 + 4 + sw(tail, "F-Reg", R) + 10);
    } else {
      rows.push(10 + indent + sw(leg(cfg, "transfer", TRANSFER_KEY), "F-Reg", R) + 10);
      rows.push(10 + indent + sw(leg(cfg, "walk", WALK_KEY), "F-Reg", R) + 10);
    }
    if (cfg.uwKey) rows.push(10 + indent + sw(leg(cfg, "paren", UW_KEY_TEXT), "F-Reg", R) + 10);
    for (const line of extraLegendLines(cfg)) rows.push(10 + indent + sw(line, "F-Reg", R) + 10);
    return Math.ceil(Math.max(w, ...rows));
  }

  /**
   * Narrowest columns that show this poster's text without cutting it off:
   * LED signs in the diagram, the stop bar's "Stop #..., on ..." line, and the
   * heading + LED sign of each destination band.
   */
  function textNeeds(cfg) {
    let col = 0;
    for (const it of cfg.items) {
      const nx = (it.lane ? SPUR_REL : LINE_REL) + 14;
      for (const s of it.chips || []) col = Math.max(col, nx - 6 + ledWidth(s) + 2);
    }
    const sub = `Stop #${cfg.stopId}${cfg.street ? ", " + cfg.street : ""}`;
    col = Math.max(col, LINE_REL + 14 + 8 + sw(sub, "F-Reg", 6.6));
    let rw = 0;
    for (const dest of cfg.dests) {
      if (!dest.blocks.length) continue;
      const lab = bandLabel(dest);
      let tiles = 0;
      if (cfg.routes.length > 1 || cfg.bandRoutes) {
        for (const rn of dest.tiles && dest.tiles.length ? dest.tiles : dest.routes) {
          const tile = cfg.routes.find((t) => t.label === rn) || cfg.routes.find((t) => t.route === rn);
          tiles += badgeW(tile ? tile.label : rn, 7.8) + 1.8;
        }
        tiles += 3;
      }
      rw = Math.max(rw, 10 + tiles + sw(lab, "F-Bold", 12) + 8 + ledWidth(dest.sign, 6.4, 0.5) + 8);
    }
    return { col: Math.ceil(col), rw: Math.ceil(rw) };
  }

  const NAME_GROW_MAX = 1.1; // stop names on a stretched poster grow by at most this factor
  const NAME_GROW_SKIP = 3; // ... judged without up to this many very long names
  const TIGHT_GAIN = 1.03; // the tighter tier must print at least this much larger to be used

  function plan(cfg, opts) {
    opts = opts || {};
    setUserSizes(opts.edits && opts.edits.sizes);
    cfg = withOptions(cfg, opts);
    setWalkUnit(cfg.walkUnit);
    const items = cfg.items;
    const legH = legendHeight(cfg);
    setNameScale(1);

    // row measurements depend on the diagram column width (and the name size) only
    const measured = new Map();
    const measure = (colW) => {
      const key = colW + "|" + NAME_K;
      let m = measured.get(key);
      if (!m) {
        setGeo({ colW, rw: RW0 });
        m = { Ls: items.map((it, i) => measureItem(it, i === items.length - 1)), bar: stopBar(cfg) };
        measured.set(key, m);
      }
      return m;
    };

    const dChoices = opts.cols && opts.cols !== "auto" ? [Number(opts.cols)] : [1, 2, 3];
    const tChoices = opts.tcols && opts.tcols !== "auto" ? [Number(opts.tcols)] : [1, 2];
    const fitLetter = opts.fit === "letter";
    const lim = Object.assign({}, FIT_LIMITS, opts.fitLimits || {});
    {
      const need = textNeeds(cfg);
      lim.rwMin = Math.max(lim.rwMin, legendMinWidth(cfg), need.rw);
      lim.colMin = Math.max(lim.colMin, need.col);
      lim.colMax = Math.max(lim.colMax, lim.colMin);
      lim.rwMax = Math.max(lim.rwMax, lim.rwMin);
    }

    const tiers = [
      { tau: 0.55, minFs: 11 },
      { tau: 0, minFs: 9 },
    ];
    const attempt = (cand, tier) => {
      const { nc, tc, H, geo } = cand;
      const { Ls, bar } = measure(geo ? geo.colW : COL_W0);
      setGeo(geo || null);
      const HB = H - M - 58;
      const barTop = HB - 18;
      const firstTop = barTop - bar.h - 16;
      const otherTop = barTop - 38;
      const availTables = barTop - (FOOT_TOP + 12);
      const tab = fitTables(cfg, availTables, tier.minFs, tc);
      if (!tab) return null;
      const cols = splitColumns(items, Ls, nc, firstTop, otherTop, tier.tau);
      if (!cols) return null;
      return { ...cand, HB, barTop, firstTop, otherTop, Ls, bar, tab, cols, legH, tier };
    };

    let best;
    if (fitLetter) {
      // For a target scale s the page is exactly 612/s x 792/s (or rotated).
      // Find the largest s that still fits, by bisection, then take the layout
      // whose columns are closest to their normal widths.
      const fitOn = (land, tier) => {
        const PW = land ? LETTER_H : LETTER_W;
        const PH = land ? LETTER_W : LETTER_H;
        const solve = (s) => {
          const Wb = PW / s;
          const H = PH / s;
          let top = null;
          for (const nc of dChoices)
            for (const tc of tChoices) {
              const geo = fitGeo(Wb, nc, tc, lim);
              if (!geo) continue;
              const W = Math.min(Wb, M + nc * (geo.colW + 16) + tc * (geo.rw + 16) - 16 + M);
              const got = attempt({ nc, tc, H, W, geo, land, area: W * H, scale: Math.min(1, PW / W, PH / H) }, tier);
              if (!got) continue;
              got.q = Math.min(geo.colW / COL_W0, geo.rw / RW0);
              if (!top || got.q > top.q) top = got;
            }
          return top;
        };
        const full = solve(1);
        if (full) return full;
        let lo = 0.4;
        let hi = 1;
        let loSol = solve(lo);
        if (!loSol) return null;
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          const sol = solve(mid);
          if (sol) (lo = mid), (loSol = sol);
          else hi = mid;
        }
        return loSol;
      };
      const pick = (land) => {
        const a = fitOn(land, tiers[0]);
        const b = fitOn(land, tiers[1]);
        if (a && b) return b.scale > a.scale * (opts.tightGain || TIGHT_GAIN) ? b : a;
        return a || b;
      };
      const portrait = opts.orientation === "landscape" ? null : pick(false);
      let landscape = null;
      // landscape is always worked out, so the page can offer it with its percentage
      landscape = pick(true);
      if (opts.orientation === "landscape") best = landscape;
      else {
        best = portrait;
        if ((!best || best.scale < PORTRAIT_MIN) && landscape && (!best || landscape.scale > best.scale)) best = landscape;
      }
      // what the other orientation would print at (the page offers a rotate button)
      let other = best && best.land ? (opts.orientation === "landscape" ? pick(false) : portrait || pick(false)) : landscape;
      if (best) best = { ...best, altScale: other ? other.scale : null };
    } else {
      const cands = [];
      const heights = [];
      if (opts.height && opts.height !== "auto") heights.push(Number(opts.height));
      else for (let h = 792; h <= 1728; h += 36) heights.push(h);
      // normal widths, unless some text would not fit them (long LED signs)
      const need = textNeeds(cfg);
      const wide = need.col > COL_W0 || need.rw > RW0;
      const geo = wide ? { colW: Math.max(COL_W0, need.col), rw: Math.max(RW0, need.rw) } : null;
      for (const nc of dChoices)
        for (const tc of tChoices)
          for (const H of heights) {
            const W = M + nc * ((geo ? geo.colW : COL_W0) + 16) + tc * ((geo ? geo.rw : RW0) + 16) - 16 + M;
            // Very tall, narrow pages are penalised so a wider page wins once the
            // aspect ratio gets silly (e.g. 8.5 x 24 in vs 12.8 x 14 in).
            const cost = W * H * (1 + Math.max(0, H / W - 1.7) * 0.6);
            cands.push({ nc, tc, H, W, geo, area: W * H, cost });
          }
      // cheapest page first; on a tie prefer the narrower page
      cands.sort((a, b) => a.cost - b.cost || a.W - b.W);
      for (const tier of tiers) {
        for (const cand of cands) {
          const got = attempt(cand, tier);
          if (got) {
            best = got;
            break;
          }
        }
        if (best) break;
      }
    }
    if (!best) throw new Error("This stop has too much information to fit on one poster.");
    // A stretched poster has spare height: the stop names grow (and the minutes, see drawDiagram), by at most
    // NAME_GROW_MAX, to the largest size at which every name keeps its full size (none has to be
    // shrunk to fit its width) and every stop still has its comfortable spacing. Up to
    // NAME_GROW_SKIP very long names may be left out of that test; they shrink on their own.
    if (cfg.stretchLines) {
      for (let k = NAME_GROW_MAX; k > 1.001; k -= 0.025) {
        setNameScale(k);
        const got = attempt(best, { tau: 1, minFs: best.tier.minFs });
        if (!got) continue;
        const shrunk = got.Ls.filter((L) => L.fs < NAME_FS - 0.01).length;
        if (shrunk > NAME_GROW_SKIP) continue;
        best = { ...best, Ls: got.Ls, bar: got.bar, cols: got.cols, nameK: k };
        break;
      }
    }
    if (!best.nameK) setNameScale(1);
    setGeo(best.geo || null);
    return best;
  }

  // ------------------------------------------------------------ drawing
  function drawDiagram(d, cfg, P, RC, BAR) {
    if (BWM) RC = BW_TILE; // black and white: the route line is the same dark grey as the header tiles
    const items = cfg.items;
    const { Ls, bar, HB, barTop } = P;
    P.cols.forEach((col, c) => {
      const ox = M + c * COL_PITCH;
      const LX = ox + LINE_REL;
      const SX = ox + SPUR_REL;
      const X1 = ox + COL_W;
      const firstTop = c === 0 ? P.firstTop : P.otherTop;
      const ys = placeRows(items, Ls, col, c, firstTop, cfg.stretchLines ? (P.cols.length > 1 ? 1.5 : 1) : 0, barTop - bar.h / 2 - firstTop);
      const rows = [];
      for (let i = col.s; i <= col.e; i++) rows.push({ it: items[i], L: Ls[i], y: ys[i - col.s], i });

      let yStart;
      if (c === 0) {
        d.rect(ox, barTop - bar.h, COL_W, bar.h, { fill: BAR, r: 3 });
        yStart = barTop - bar.h / 2; // the stop dot sits in the middle of the bar
      } else {
        yStart = barTop - 22;
      }
      // continuation dashes: the line carries on from earlier stops (not drawn
      // when every trip starts at this stop) and into the next column
      const dashes = (yFirst, color) => {
        for (let k = 0; k < 3; k++) {
          const yt = yFirst - k * DASH_PITCH;
          d.line(LX, yt, LX, yt - DASH_LEN, { stroke: color, sw: 2.8 });
        }
      };
      // top dashes sit right against whatever the line starts with (the stop dot, or the line)
      const topGap = DASH_PITCH - DASH_LEN;
      if (c > 0) dashes(yStart + topGap + DASH_LEN + 2 * DASH_PITCH, RC);
      if (c === 0) {
        d.text(ox + LINE_REL + 14, barTop - (bar.lines.length > 1 ? 15 : 17), bar.lines[0], "F-Bold", bar.fs, WHITE);
        if (bar.lines.length > 1) d.text(ox + LINE_REL + 14, barTop - 15 - bar.fs * 1.15, bar.lines[1], "F-Bold", bar.fs, WHITE);
        let sub = `Stop #${cfg.stopId}${cfg.street ? ", " + cfg.street : ""}`;
        let sf = 7.8;
        while (sw(sub, "F-Reg", sf) > COL_W - (LINE_REL + 14) - 8 && sf > 6.2) sf -= 0.2;
        sub = ellipsize(sub, "F-Reg", sf, COL_W - (LINE_REL + 14) - 8);
        d.text(ox + LINE_REL + 14, barTop - bar.h + 10, sub, "F-Reg", sf, WHITE);
      }

      const mainRows = rows.filter((r) => !r.it.lane);
      let lastMainY = mainRows.length ? mainRows[mainRows.length - 1].y : yStart;
      let endsAtRow = mainRows.length > 0;

      // side branches (some run out and rejoin the main line)
      const spurs = [];
      for (let k = 0; k < rows.length; k++) {
        if (!rows[k].it.spurStart) continue;
        let e = k;
        while (e + 1 < rows.length && rows[e + 1].it.lane && !rows[e + 1].it.spurStart) e++;
        const yPrev = k > 0 ? rows[k - 1].y : yStart;
        const gap = yPrev - rows[k].y;
        // The branch leaves below the previous stop's transfer badges (its curve sweeps right
        // over the badge area), never through them.
        const prevBottom = k > 0 ? rows[k - 1].L.bottom : 0;
        let off = Math.max(8, Math.min(24, gap * 0.5));
        off = Math.max(off, Math.min(prevBottom + 5, gap - 14));
        const y1 = yPrev - off;
        const sp = { k, e, y1, join: null };
        if (rows[e].it.rejoin) {
          const yE = rows[e].y;
          const nxt = rows[e + 1];
          const room = nxt ? yE - nxt.y : 40;
          const len = Math.max(10, Math.min(20, room * 0.6));
          sp.join = yE - len;
          if (sp.join < lastMainY) endsAtRow = false;
          lastMainY = Math.min(lastMainY, sp.join);
        }
        spurs.push(sp);
      }

      // A side branch that ends the column (it does not rejoin) leaves the main line running on
      // beside it, down to the bottom of the column, where the dashes carry it into the next one.
      if (c < P.cols.length - 1 && rows.length && rows[rows.length - 1].it.lane) {
        const last = rows.length - 1;
        if (spurs.some((sp) => sp.e === last && sp.join == null)) {
          lastMainY = Math.min(lastMainY, rows[last].y);
          endsAtRow = false;
        }
      }

      // below the last stop of a column that carries on, a short stretch of line runs out of the
      // node before the dashes begin (mirrors the line that leads into the first stop up top)
      const tail = c < P.cols.length - 1 && endsAtRow ? 5.6 + TAIL_LEN : 0;
      d.line(LX, yStart, LX, lastMainY - tail, { stroke: RC, sw: 5 });
      if (c === 0) {
        // In the stop bar the line comes in from above as heavy dashes (unless
        // every trip starts here) and leaves through the bottom of the bar.
        const inBar = RC; // the route line keeps its own color inside the bar
        // a thin white outline keeps the line (navy, or black in b/w) from sinking into the dark bar
        const outlined = true;
        // `ends`: the outline also wraps the ends of a dash (a long line only needs its sides)
        const inLine = (y0, y1, ends) => {
          // an outlined dash is drawn a little shorter so its outline leaves a visible gap
          const t = ends && outlined ? 0.6 : 0;
          const e = ends ? 1.2 - t : 0;
          if (outlined) d.line(LX, Math.min(y0, y1) - e, LX, Math.max(y0, y1) + e, { stroke: WHITE, sw: 7.4 });
          d.line(LX, y0 + t, LX, y1 - t, { stroke: inBar, sw: 5 });
        };
        inLine(yStart, barTop - bar.h);
        // the navy runs a little past the bar's edge, over the outline's antialiased end, so the
        // line inside and outside the bar join without a pale seam
        if (outlined) d.line(LX, barTop - bar.h + 2, LX, barTop - bar.h - 2, { stroke: inBar, sw: 5 });
        if (!cfg.startsHere) {
          // dashes up to the top of the bar, the last one poking out a little
          const half = bar.h / 2;
          const starts = [];
          for (let o = 7.4; o < half; o += 8.2) starts.push(o);
          const shift = half + 3 - (starts[starts.length - 1] + 5.2);
          for (const o of starts) {
            const y0 = yStart + o + shift;
            inLine(y0, y0 + 5.2, true);
          }
        }
      }
      if (c < P.cols.length - 1) dashes(lastMainY - tail - (DASH_PITCH - DASH_LEN), RC);

      for (const sp of spurs) {
        const pts = [
          ["M", LX, sp.y1],
          ["C", LX, sp.y1 - 8, SX, sp.y1 - 3, SX, sp.y1 - 14],
          ["L", SX, rows[sp.e].y],
        ];
        if (sp.join != null) {
          const yE = rows[sp.e].y;
          const len = yE - sp.join;
          pts.push(["C", SX, yE - len * 0.55, LX, yE - len * 0.45, LX, sp.join]);
        }
        d.path(pts, { stroke: RC, sw: 5 });
      }

      // first-stop dot (this stop)
      if (c === 0) {
        d.circle(LX, yStart, 5.2, { fill: WHITE });
        d.circle(LX, yStart, 2.6, { fill: RC });
      }

      const finalIdx = items.length - 1;
      for (const r of rows) {
        const { it, L, y } = r;
        const lx = it.lane ? SX : LX;
        if (it.terminal && BWM) {
          // bullseye
          d.circle(lx, y, 6.8, { fill: BLACK });
          d.circle(lx, y, 5, { fill: WHITE });
          d.circle(lx, y, 3.4, { fill: BLACK });
        } else if (it.terminal) {
          d.circle(lx, y, 6.4, { fill: AMBER });
          d.circle(lx, y, 4.4, { fill: LED_BG });
        } else {
          d.circle(lx, y, 5.6, { fill: RC });
          d.circle(lx, y, 3.6, { fill: WHITE });
        }
        // on a stretched poster whose names grew, the minutes grow with them: half a point
        // smaller than the names (never below their normal size)
        const minFs = Math.max(10.5, NAME_FS - 0.5) * USER.minutes;
        if (it.lane) {
          const f = minFs - 1.5;
          d.text(SX - 9, y - 3.2 * (f / 9), `${it.min}\u2019`, "F-Semi", f, INK, { anchor: "end" });
        } else d.text(LX - 12, y - 3.6 * (minFs / 10.5), `${it.min}\u2019`, "F-Semi", minFs, INK, { anchor: "end" });

        // name lines
        let ly = y - 3.4;
        // Termini: white name on a black box, so it is clear the route stops here
        const boxed = !!it.terminal;
        const padX = boxed ? 4 : 0;
        const nameX = ox + L.nxn;
        // route tile(s) for stops only a partner route serves (the D on a 75/D poster)
        if (L.tags) {
          let tx = ox + L.nx;
          for (const tg of L.tags) tx = badge(d, tx, ly + L.fs * 0.3, { n: tg.n, c: BWM ? BW_TILE : tg.c }, xbH(), xbFs(), xbMin());
        }
        if (boxed) {
          const wMax = Math.max(...L.lines.map((ln) => sw(ln, L.font, L.fs)));
          const top = ly + L.fs * 0.86 + 2.2;
          const bot = ly - (L.lines.length - 1) * NAME_PITCH - L.fs * 0.26 - 2.2;
          d.rect(nameX - padX, bot, wMax + 2 * padX, top - bot, { fill: BLACK, r: 2 });
        }
        L.lines.forEach((ln, li) => {
          d.text(nameX, ly, ln, L.font, L.fs, boxed ? WHITE : INK);
          if (li === L.lines.length - 1) {
            const nw = sw(ln, L.font, L.fs);
            const wBox = boxed ? Math.max(...L.lines.map((l2) => sw(l2, L.font, L.fs))) + padX : nw;
            // the number sits beside the last name line, or below it flush left with the name block
            // (on a small line of its own)
            let ix = nameX + wBox + 3;
            let iy = ly;
            if (L.idBelow) {
              ix = ox + L.idX;
              iy = L.idShared ? y - L.yOff - 2.6 : ly - L.idStep;
            }
            if (L.idTxt) d.text(ix, iy, L.idTxt, "F-Reg", ID_FS, GREY);
            if (it.marker) {
              const mx = ix + (L.idTxt ? sw(L.idTxt, "F-Reg", ID_FS) + 7 : 4.5);
              d.circle(mx, iy + 2.6, 4.3, { fill: DGREY });
              d.text(mx, iy + 0.2, it.marker, "F-Bold", 6.4, WHITE, { anchor: "middle" });
            }
          }
          ly -= NAME_PITCH;
        });
        ly -= L.idExtra;
        ly -= L.alsoGap; // clear of the black terminus box
        for (const a of L.also) {
          if (a.sub) {
            d.text(ox + L.nx, ly + 1.5, a.text, "F-Ital", 7, GREY);
            ly -= NAME_PITCH * 0.72;
            continue;
          }
          d.text(ox + L.nx, ly, a.text, "F-Semi", a.fs || 8.6, DGREY);
          if (a.id != null) d.text(ox + L.nx + sw(a.text, "F-Semi", a.fs || 8.6) + 3, ly, `#${a.id}`, "F-Reg", ALT_ID_FS, GREY);
          ly -= NAME_PITCH;
        }
        // transfers
        if (L.xf) {
          L.xf.lines.forEach((items2, k) => {
            const yy = y - L.yOff - XFER_PITCH * k;
            drawTransferLine(d, items2.map((p) => ({ ...p, x: p.x + ox })), yy);
          });
        }
        for (const ch of L.chips) {
          const yy = y - L.yOff - XFER_PITCH * ch.line;
          ledChip(d, ox + ch.x, yy, ch.sign);
        }
        L.termLines.forEach((ln, k) => drawSegs(d, ox + L.nx, y - L.termY - k * 8.6, ln, 7));
        if (L.noteLines.length) {
          L.noteLines.forEach((ln, k) => {
            d.text(ox + L.nx, y - L.noteY - k * 8.6, ln, "F-Ital", 6.6, GREY);
          });
        }
      }
    });
  }

  function bandLabel(dest) {
    return dest.heading || (dest.direction ? `${dest.direction} towards` : "Towards");
  }

  function drawBand(d, cfg, dest, x, y, w, RX1) {
    // light tint of the route color, "towards" label, amber destination sign
    d.rect(x, y - BAND_H, w, BAND_H, BWM ? { fill: "#ececec", stroke: BLACK, sw: 0.9, r: 3 } : { fill: tint(dest.color, 0.16), r: 3 });
    let bx = x + 10;
    if (cfg.routes.length > 1 || cfg.bandRoutes) {
      for (const rn of dest.tiles && dest.tiles.length ? dest.tiles : dest.routes) {
        // the square carries the trips' own code (R1, R, D2), not just the route letter
        const tile = cfg.routes.find((t) => t.label === rn) || cfg.routes.find((t) => t.route === rn);
        bx = badge(
          d,
          bx,
          y - BAND_H / 2,
          { n: tile ? tile.label : rn, c: BWM ? BW_TILE : tile ? tile.color : dest.color, t: tile && tile.textColor },
          11,
          7.8
        );
      }
      bx += 3;
    }
    const lab = bandLabel(dest);
    d.text(bx, y - BAND_H / 2 - 4.1, lab, "F-Bold", 12, INK);
    const cx0 = bx + sw(lab, "F-Bold", 12) + 8;
    const fl = fitLed(dest.sign, x + w - 8 - cx0, 10.4, 0.5, 6.4);
    ledChip(d, cx0, y - BAND_H / 2, fl.text, 16, fl.fs, 0.5);
  }

  /** Draws the table columns; returns {legendTop, legendX} for the legend unit. */
  function drawTables(d, cfg, P, RX0, TOP) {
    const { fs: BFS, gap: GAP, bw: BW, bh: BH, cols: COLS } = P.tab;
    let legend = null;
    P.tab.columns.forEach((col, k) => {
      const x0 = RX0 + k * TCOL_PITCH;
      const x1 = x0 + RW;
      let y = TOP;
      for (const u of col.units) {
        y -= u.gapBefore;
        if (u.kind === "legend") {
          // The key sits at the bottom of the page, just above the footer.
          legend = { x: x0, top: Math.min(y, FOOT_TOP + 12 + P.legH) };
          y -= u.h;
          continue;
        }
        if (u.kind === "head" || u.repeat) {
          drawBand(d, cfg, u.dest, x0, y, RW, x1);
          y -= BAND_H + BAND_GAP;
        }
        const b = u.block;
        d.text(x0, y - 12, b.label, "F-Bold", 10.5, INK);
        d.line(x0, y - 16.5, x1, y - 16.5, { stroke: INK, sw: 0.9 });
        y -= DAY_H;
        b.times.forEach((t, i) => {
          const c = i % COLS;
          const row = Math.floor(i / COLS);
          const x = x0 + c * (BW + GAP);
          const yBot = y - (row + 1) * BH - row * GAP;
          const f = fmtTime(t[0], t[1]);
          const font = f.pm ? "F-Bold" : "F-Med";
          const ek = t[5] ? { e: `uw:${t[5]}` } : {};
          d.rect(x, yBot, BW, BH, { fill: f.pm ? PM_FILL : WHITE, stroke: INK, sw: 1, ...ek });
          // A marked trip (runs only on some days of the block) carries its symbol after the
          // time; the pair is centered and the time shrinks if the two would not fit the box.
          const mark = t[3] ? ASTERISKS[t[3] - 1] || "*" : "";
          // a trip marked as running only while UW is in session has its time in parentheses
          const label = t[4] ? `(${f.label})` : f.label;
          // edit mode can resize the times: up to what the box holds, down to anything
          let tfs = USER.times === 1 ? BFS : Math.min(BFS * USER.times, BH / 1.5);
          const markW = (s) => (mark ? sw(mark, "F-Bold", s * 0.8) + 1.2 : 0);
          while ((mark || t[4] || USER.times > 1) && tfs > 7 && sw(label, font, tfs) + markW(tfs) > BW - 6.5) tfs -= 0.5;
          const lw = sw(label, font, tfs);
          const mw = markW(tfs);
          const tx = x + BW / 2 - mw / 2;
          const base = yBot + BH / 2 - tfs * 0.34;
          d.text(tx, base, label, font, tfs, INK, { anchor: "middle", ...ek });
          if (t[2]) d.line(tx - lw / 2, base - 2.4, tx + lw / 2, base - 2.4, { stroke: INK, sw: 1.1 });
          if (mark) d.text(tx + lw / 2 + 1.2, base + tfs * 0.3, mark, "F-Bold", tfs * 0.8, INK, ek);
        });
        const rws = Math.ceil(b.times.length / COLS) || 1;
        y -= rws * BH + (rws - 1) * GAP;
        if (u.notes && u.notes.length) {
          y -= 4;
          u.notes.forEach((ln, i) =>
            typeof ln === "string" ? d.text(x0, y - 6.4 - i * 8.8, ln, "F-Ital", NOTE_FS, DGREY) : drawNoteWords(d, x0, y - 6.4 - i * 8.8, ln)
          );
          y -= u.notes.length * 8.8;
        }
      }
    });
    return legend;
  }

  function drawLegend(d, cfg, RX0, RWd, lgTop, legH) {
    d.rect(RX0, lgTop - legH, RWd, legH, BWM ? { fill: "#f4f4f4", stroke: BLACK, sw: 0.9, r: 4 } : { fill: "#f3f1ed", r: 4 });
    const lx = RX0 + 10;
    let ly = lgTop - 17;
    const kw = 36;
    const kh = 18;
    d.text(lx, ly - 3.4, "Key:", "F-Bold", 9.5, INK);
    d.line(lx, ly - 6.2, lx + sw("Key:", "F-Bold", 9.5), ly - 6.2, { stroke: INK, sw: 0.9 });
    const tx0 = lx + legendTextIndent(cfg);
    const keyRoom = Math.max(40, RWd - (tx0 - RX0) - 8);
    const keyLine = (txt) => ellipsize(txt, "F-Reg", 8.4, keyRoom);
    let kx = tx0; // the AM box lines up with the text of the rows below
    d.rect(kx, ly - kh / 2, kw, kh, { fill: WHITE, stroke: INK, sw: 1 });
    d.text(kx + kw / 2, ly - 3.6, "AM", "F-Med", 10.5, INK, { anchor: "middle" });
    let px = kx + kw + 8;
    d.rect(px, ly - kh / 2, kw, kh, { fill: PM_FILL, stroke: INK, sw: 1 });
    d.text(px + kw / 2, ly - 3.6, "PM", "F-Bold", 10.5, INK, { anchor: "middle" });
    const ly3 = ly - 22;
    d.text(lx + 1, ly3 - 3.8, leg(cfg, "minuteSample", "15\u2019"), "F-Semi", 11, INK);
    d.text(tx0, ly3 - 3.0, keyLine(leg(cfg, "minutes", MINUTES_KEY)), "F-Reg", 8.4, INK);
    const ly4 = ly3 - 22;
    let bx = lx;
    for (const r of legendSamples(cfg)) {
      if (r.gap) bx += 4;
      bx = badge(d, bx, ly4, r, 11, 7.8) + (r.near ? 1.2 : 0);
    }
    if (cfg.plainTransfers) {
      // "near" sits in a black box, like the outlined badges on the stops
      const a = leg(cfg, "transferAt", TRANSFER_AT);
      const near = leg(cfg, "nearWord", NEAR_WORD);
      const tail = leg(cfg, "transferTail", TRANSFER_TAIL);
      const nx0 = tx0 + sw(a, "F-Reg", 8.4) + 4;
      const nw = sw(near, "F-Reg", 8.4) + 6;
      d.text(tx0, ly4 - 3.0, a, "F-Reg", 8.4, INK);
      d.rect(nx0, ly4 - 6.6, nw, 11.4, { stroke: BLACK, sw: BWM ? 1 : 0.95, dash: NEAR_DASH });
      d.text(nx0 + 3, ly4 - 3.0, near, "F-Reg", 8.4, INK);
      d.text(nx0 + nw + 4, ly4 - 3.0, tail, "F-Reg", 8.4, INK);
    } else d.text(tx0, ly4 - 3.0, keyLine(leg(cfg, "transfer", TRANSFER_KEY)), "F-Reg", 8.4, INK);
    const ly5 = ly4 - 22;
    if (!cfg.plainTransfers) {
      const ws = walkSample(cfg);
      drawTransferLine(d, layoutTransfers([{ routes: [{ n: ws.n, c: ws.c }], walk: ws.ft }], lx, 999).lines[0], ly5);
      d.text(tx0, ly5 - 3.0, keyLine(leg(cfg, "walk", WALK_KEY)), "F-Reg", 8.4, INK);
    }
    let my = cfg.plainTransfers ? ly4 : ly5;
    const onlyTrips = leg(cfg, "onlyTrips", ONLY_TRIPS);
    for (const m of cfg.markers || []) {
      my -= 17;
      d.circle(lx + 7, my + 2.6, 4.6, { fill: DGREY });
      d.text(lx + 7, my + 0.1, m.letter, "F-Bold", 6.8, WHITE, { anchor: "middle" });
      d.text(tx0, my - 0.4, onlyTrips, "F-Reg", 8.4, INK);
      const sx = tx0 + sw(onlyTrips, "F-Reg", 8.4) + 5;
      const fl = fitLed(m.signs.join(" / "), RX0 + RWd - 8 - sx, 6.2, 0.55, 4.6);
      ledChip(d, sx, my + 2.4, fl.text, 11, fl.fs, 0.55);
    }
    let lastRow = my;
    if (cfg.uwKey) {
      // same row pitch as the rows above it (22 pt, or 17 pt after the "only trips towards" rows)
      const hasM = (cfg.markers || []).length > 0;
      const c = (hasM ? my + 2.6 : my) - uwPitch(cfg);
      d.text(lx + 1, c - 3.3, leg(cfg, "parenSample", "(5:14)"), "F-Semi", 9.5, INK);
      d.text(tx0, c - 3.0, keyLine(leg(cfg, "paren", UW_KEY_TEXT)), "F-Reg", 8.4, INK);
      lastRow = c;
    }
    extraLegendLines(cfg).forEach((line, i) => {
      const yy = lastRow - 17 * (i + 1);
      d.text(tx0, yy - 0.4, keyLine(line), "F-Reg", 8.4, INK);
    });
  }

  function drawFooter(d, cfg, RC, RX0, RWd0, W) {
    const FB = M + 2;
    // The navy box is at least as wide as its text needs; when the diagram
    // columns are narrow it grows into the space under the next column, and
    // the right-hand block (yellow box, validity, disclaimer) starts after it.
    const brand = footerBrand(cfg);
    const F1 = brand.name;
    const F2 = brand.url;
    const F3 = [brand.phone, brand.email].filter(Boolean).join("    ");
    const need = Math.max(sw(F1, "F-Bold", 9.5), sw(F2, "F-Bold", 15.5), F3 ? sw(F3, "F-Reg", 8.4) : 0) + 24;
    const room = Math.max(COL_W, RX0 - M - 16);
    const footW = Math.max(COL_W, Math.min(Math.ceil(need), room));
    const k = Math.min(1, (footW - 24) / (need - 24));
    // black and white: an outline like the yellow box, so it does not compete with the current stop
    d.rect(M, FB, footW, 64, BWM ? { fill: WHITE, stroke: BLACK, sw: 1.6, r: 3 } : { fill: RC, r: 3 });
    const FT = BWM ? BLACK : WHITE;
    if (F1) d.text(M + 12, FB + 48, F1, "F-Bold", 9.5 * k, FT);
    if (F2) d.text(M + 12, FB + 28, F2, "F-Bold", 15.5 * k, FT);
    // phone on the left, e-mail flush right
    if (brand.phone) d.text(M + 12, FB + 11, brand.phone, "F-Reg", 8.4 * k, FT);
    if (brand.email) d.text(M + footW - 12, FB + 11, brand.email, "F-Reg", 8.4 * k, FT, { anchor: "end" });

    const xr = Math.min(RX0, M + footW + 16);
    const RWd = RX0 + RWd0 - xr;
    const RX1 = RX0;
    RX0 = xr;

    const ybh = 27;
    const yby = FB + 64 - ybh;
    d.rect(RX0, yby, RWd, ybh, BWM ? { fill: WHITE, stroke: BLACK, sw: 1.6, r: 3 } : { fill: YELLOW, r: 3 });
    d.circle(RX0 + 15, yby + ybh / 2, 8, { stroke: INK, sw: 1.8 });
    d.text(RX0 + 15, yby + ybh / 2 - 4.3, "!", "F-Bold", 12, INK, { anchor: "middle" });
    const notice = footerNotice(cfg);
    const t1 = notice.title;
    const t2 = notice.url;
    if (t1 && t2 && 31 + sw(t1, "F-Bold", 10.5) + 5 + sw(t2, "F-Ital", 8.5) + 8 <= RWd) {
      d.text(RX0 + 31, yby + 9.5, t1, "F-Bold", 10.5, INK);
      d.text(RX0 + 31 + sw(t1, "F-Bold", 10.5) + 5, yby + 9.6, t2, "F-Ital", 8.5, INK);
    } else if (t1 && t2) {
      // narrow box: the address goes on a second line
      d.text(RX0 + 31, yby + 15.2, t1, "F-Bold", 10.5, INK);
      d.text(RX0 + 31, yby + 4.6, t2, "F-Ital", 8.5, INK);
    } else if (t1 || t2) {
      d.text(RX0 + 31, yby + 9.5, t1 || t2, t1 ? "F-Bold" : "F-Ital", t1 ? 10.5 : 8.5, INK);
    }
    void RX1;

    // Validity line: dates in bold
    const VFS = 7.2;
    let vx = RX0;
    const vy = FB + 21;
    const piece = (txt, font) => {
      d.text(vx, vy, txt, font, VFS, "#333333");
      vx += sw(txt, font, VFS);
    };
    if (cfg.validFrom && cfg.validFromOnly) {
      piece("Valid from ", "F-Ital");
      piece(cfg.validFrom, "F-Bold");
      piece(".", "F-Ital");
    } else if (cfg.validFrom && cfg.validTo) {
      piece("Valid from ", "F-Ital");
      piece(cfg.validFrom, "F-Bold");
      piece(" until ", "F-Ital");
      piece(cfg.validTo, "F-Bold");
      piece(".", "F-Ital");
    } else {
      piece(`Valid ${cfg.valid}.`, "F-Bold");
    }
    // Disclaimer: two fixed lines at one shared size
    const dLines = footerDisclaimer(cfg);
    if (dLines.length) {
      let dfs = 6.4;
      while (Math.max(...dLines.map((l) => sw(l, "F-Reg", dfs))) > RWd && dfs > 4.8) dfs = Math.round((dfs - 0.1) * 10) / 10;
      dLines.forEach((ln, k) => d.text(RX0, FB + 12 - k * (dfs + 2), ln, "F-Reg", dfs, "#333333"));
    }

    // the data source, small and vertical, flowing into the right margin (option "noSource" omits it)
    if (cfg.noSource) return;
    const src = cfg.source != null ? String(cfg.source).trim() : `Source: Metro Transit GTFS ${cfg.gtfs}`;
    if (!src) return;
    const x = W - 13;
    const y = d.Y(FB + 4);
    d.raw(
      `<text class="fr" transform="translate(${x} ${y}) rotate(-90)" font-size="6" fill="${GREY}">${esc(src)}</text>`
    );
  }

  function footerBrand(cfg) {
    if (!cfg.brand) {
      return {
        name: "City of Madison Metro Transit",
        url: "cityofmadison.com/metro",
        phone: "(608) 266-4466",
        email: "mymetrobus@cityofmadison.com",
      };
    }
    const b = cfg.brand;
    return {
      name: b.name == null ? "" : String(b.name),
      url: b.url == null ? "" : String(b.url),
      phone: b.phone == null ? "" : String(b.phone),
      email: b.email == null ? "" : String(b.email),
    };
  }
  function footerNotice(cfg) {
    if (!cfg.notice) return { title: "Check for detours and holidays", url: "cityofmadison.com/metro" };
    return {
      title: cfg.notice.title == null ? "" : String(cfg.notice.title),
      url: cfg.notice.url == null ? "" : String(cfg.notice.url),
    };
  }
  function footerDisclaimer(cfg) {
    if (!cfg.disclaimer) {
      return [
        "This is a citizen-made poster intended to improve accessibility, not an official Metro Transit bulletin.",
        "The departures shown are provided for information only. Please arrive at your stop 5 minutes ahead of schedule.",
      ];
    }
    return (Array.isArray(cfg.disclaimer) ? cfg.disclaimer : [cfg.disclaimer])
      .map((s) => String(s == null ? "" : s))
      .filter((s) => s.trim())
      .slice(0, 2);
  }

  // ------------------------------------------------------------ fonts / document
  const FAMILY = { LED: "BKKMono", other: "BKKFira" };

  function fontFaceCss(resolve) {
    return Object.keys(METRICS)
      .map((k) => {
        const m = METRICS[k];
        const fam = k === "LED" ? FAMILY.LED : FAMILY.other;
        return `@font-face{font-family:${fam};font-weight:${m.weight};font-style:${m.style};src:url(${resolve(
          m.file
        )}) format("woff2");}`;
      })
      .join("");
  }

  const CLASS_CSS =
    "svg.bkk text{font-kerning:none;font-variant-ligatures:none;text-rendering:geometricPrecision;white-space:pre}" +
    ".fr{font-family:BKKFira,'Fira Sans','Segoe UI',Arial,sans-serif;font-weight:400}" +
    ".fm{font-family:BKKFira,'Fira Sans','Segoe UI',Arial,sans-serif;font-weight:500}" +
    ".fs{font-family:BKKFira,'Fira Sans','Segoe UI',Arial,sans-serif;font-weight:600}" +
    ".fb{font-family:BKKFira,'Fira Sans','Segoe UI',Arial,sans-serif;font-weight:700}" +
    ".fi{font-family:BKKFira,'Fira Sans','Segoe UI',Arial,sans-serif;font-weight:400;font-style:italic}" +
    ".led{font-family:BKKMono,'Share Tech Mono',Consolas,monospace;font-weight:400}";

  // ------------------------------------------------------------ public render
  function render(cfg, opts) {
    opts = opts || {};
    cfg = withOptions(cfg, opts);
    setPalette(!!cfg.bw);
    const P = plan(cfg, opts);
    const { W, H, HB } = P;
    const d = new Doc(W, H);
    const RC = cfg.routes[0] ? cfg.routes[0].color : NAVY;
    // navy routes get a dimmer bar so their line still shows against it
    const BAR = BWM ? BLACK : norm(RC) === norm(NAVY) ? BAR_BG_DIM : BAR_BG;

    d.rect(0, 0, W, H, { fill: WHITE });
    const hl = drawHeader(d, cfg, W, HB, RC);
    drawQr(d, cfg, hl, HB, opts.logo);
    drawDiagram(d, cfg, P, RC, BAR);

    const RX0 = M + P.cols.length * COL_PITCH;
    const RWall = P.tc * TCOL_PITCH - 16;
    const legend = drawTables(d, cfg, P, RX0, HB - 18);
    if (legend) drawLegend(d, cfg, legend.x, RW, legend.top, P.legH);
    drawFooter(d, cfg, RC, RX0, RWall, W);

    const title = `Route ${cfg.routes.map((r) => r.label).join(", ")} \u2013 ${cfg.stopName} (Stop #${cfg.stopId}) timetable`;
    const style = `<style>${opts.fontCss || ""}${CLASS_CSS}</style>`;
    // Fit-to-letter: the same poster, shrunk onto a letter sheet (portrait or landscape).
    const fit = opts.fit === "letter";
    const PW = fit ? (P.land ? LETTER_H : LETTER_W) : W;
    const PH = fit ? (P.land ? LETTER_W : LETTER_H) : H;
    const sc = fit ? Math.min(1, PW / W, PH / H) : 1;
    const body = fit
      ? `<rect width="${PW}" height="${PH}" fill="#fff"/><g transform="translate(${n2((PW - W * sc) / 2)} ${n2(
          (PH - H * sc) / 2
        )}) scale(${sc})">${d.out.join("")}</g>`
      : d.out.join("");
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" class="bkk" width="${PW}pt" height="${PH}pt" viewBox="0 0 ${PW} ${PH}">` +
      `<title>${esc(title)}</title>${style}${body}</svg>`;
    return {
      svg,
      width: PW,
      height: PH,
      title,
      info: {
        columns: P.cols.length,
        scale: sc,
        landscape: !!(fit && P.land),
        otherScale: fit && P.altScale != null ? Math.min(1, P.altScale) : null, // scale if rotated
        timeFont: Math.round(P.tab.fs * sc * 10) / 10, // printed size of the departure times, pt
        pageIn: `${(PW / 72).toFixed(1)} x ${(PH / 72).toFixed(1)} in`,
        tableColumns: P.tc,
        timeBoxes: { columns: P.tab.cols, font: P.tab.fs },
        comfortable: P.tier.tau > 0,
      },
    };
  }

  /** Whole HTML page around the SVG, sized for printing / Save as PDF. */
  function htmlDocument(result, fontCssText) {
    const { svg, width, height, title } = result;
    return (
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
      `<style>${fontCssText || ""}@page{size:${width}pt ${height}pt;margin:0}html,body{margin:0;padding:0;background:#fff}` +
      `svg.bkk{display:block}</style></head><body>${svg}</body></html>`
    );
  }

  return { render, plan, htmlDocument, fontFaceCss, sw, tint, METRICS };
});
