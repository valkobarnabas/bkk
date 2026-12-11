/**
 * Browser UI: pick a stop, tick routes, get BKK-style posters.
 * Query string: ?stop=0532&route=28,38&merge=0&school=1
 */
(function () {
  "use strict";
  const S = window.MMTServed;
  const Adapter = window.BKKAdapter.create(S);
  const Search = window.BKKSearch;
  const Poster = window.BKKPoster;

  const $ = (id) => document.getElementById(id);
  const qEl = $("q"), resultsEl = $("results"), pickedEl = $("picked"), routesEl = $("routes");
  const noSchoolEl = $("noschool"), mergeEl = $("merge"), letterEl = $("letter"), plainEl = $("plain"), validEl = $("validfrom"), stretchEl = $("stretch"), bwEl = $("bw"), noSourceEl = $("nosource"), noIdsEl = $("noids"), bandEl = $("bandroutes"), goEl = $("go"), errEl = $("err"), outEl = $("out");

  let pack = null, ctx = null, selected = null, logo = null;
  let posterCount = 0;

  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function showErr(msg) {
    errEl.hidden = !msg;
    errEl.textContent = msg || "";
  }

  // ------------------------------------------------------------ data
  async function loadGzip(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Could not load " + url);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const gz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    const text = gz
      ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
      : new TextDecoder().decode(bytes);
    return JSON.parse(text);
  }

  function blobToDataUri(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function loadLogo() {
    try {
      const res = await fetch("data/metrologo-mark.png");
      if (res.ok) logo = await blobToDataUri(await res.blob());
    } catch (e) {
      /* the QR code works without the mark */
    }
  }

  // Page-level @font-face so inline SVG text uses the same fonts the layout was measured with.
  function installFonts() {
    const st = document.createElement("style");
    st.textContent = Poster.fontFaceCss((f) => "fonts/" + f);
    document.head.appendChild(st);
  }

  let fontDataCss = null;
  async function embeddedFontCss() {
    if (fontDataCss) return fontDataCss;
    const files = Object.keys(Poster.METRICS).map((k) => Poster.METRICS[k].file);
    const uris = {};
    await Promise.all(
      files.map(async (f) => {
        const res = await fetch("fonts/" + f);
        uris[f] = await blobToDataUri(await res.blob());
      })
    );
    fontDataCss = Poster.fontFaceCss((f) => uris[f]);
    return fontDataCss;
  }

  // ------------------------------------------------------------ search / pick
  function pills(routes) {
    return routes
      .map((r) => `<span class="pill" style="background:${r.c};color:${r.t}">${esc(r.n)}</span>`)
      .join("");
  }

  function renderResults(list) {
    resultsEl.hidden = !list.length;
    resultsEl.innerHTML = list
      .map((s) => {
        const dir = s.dir ? `<span class="dir">${esc(s.dir)}</span>` : "";
        return `<button type="button" class="result" data-code="${esc(s.code)}">
          <div><span class="name">${esc(s.name)}</span><span class="code">#${esc(s.code)}</span></div>
          <div class="lines">${pills(s.routes)}${dir}</div></button>`;
      })
      .join("");
  }

  function visibleRoutes() {
    if (!selected) return [];
    return noSchoolEl.checked ? selected.routes.filter((r) => !r.s) : selected.routes;
  }
  const routeInputs = () => [...routesEl.querySelectorAll("input[data-route]")];
  const chosen = () => routeInputs().filter((i) => i.checked && !i.disabled).map((i) => i.dataset.route);

  function syncRouteChecks() {
    const vis = new Set(visibleRoutes().map((r) => r.n));
    let any = false;
    for (const input of routeInputs()) {
      const hidden = !vis.has(input.dataset.route);
      input.closest("label").classList.toggle("off", hidden);
      input.disabled = hidden;
      if (hidden) input.checked = false;
      else if (input.checked) any = true;
    }
    if (!any) {
      const first = routeInputs().find((i) => !i.disabled);
      if (first) first.checked = true;
    }
    goEl.disabled = chosen().length === 0;
  }

  function showPicked(stop) {
    selected = stop;
    pickedEl.hidden = false;
    resultsEl.hidden = true;
    qEl.value = `${stop.name}  #${stop.code}`;
    $("picked-name").textContent = stop.name;
    const street = [stop.dir, stop.street].filter(Boolean).join(" ");
    $("picked-meta").textContent = `Stop #${stop.code}${street ? ", " + street : ""}`;
    routesEl.innerHTML = stop.routes
      .map(
        (r) =>
          `<label><input type="checkbox" data-route="${esc(r.n)}"${r.s ? "" : " checked"} /> <span class="pill" style="background:${r.c};color:${r.t}">${esc(r.n)}</span>${r.s ? " extra" : ""}</label>`
      )
      .join("");
    syncRouteChecks();
    outEl.hidden = true;
    showErr("");
  }

  qEl.addEventListener("input", () => renderResults(Search.searchStops(pack.stops, qEl.value)));
  qEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const hit = Search.searchStops(pack.stops, qEl.value)[0];
      if (hit) showPicked(hit);
    }
  });
  qEl.addEventListener("focus", () => qEl.select());
  // the die: fill the box with a random stop that has a regular (non-school) route
  const diceEl = $("dice");
  diceEl.addEventListener("click", () => {
    if (!pack) return;
    const pool = pack.stops.filter((s) => s.routes.some((r) => !r.s));
    if (!pool.length) return;
    let stop = pool[Math.floor(Math.random() * pool.length)];
    while (pool.length > 1 && selected && stop.code === selected.code) stop = pool[Math.floor(Math.random() * pool.length)];
    showPicked(stop);
    diceEl.classList.remove("roll");
    void diceEl.offsetWidth; // restart the spin
    diceEl.classList.add("roll");
  });
  resultsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-code]");
    if (!btn) return;
    const stop = Search.findStop(pack.stops, btn.dataset.code);
    if (stop) showPicked(stop);
  });
  routesEl.addEventListener("change", () => (goEl.disabled = chosen().length === 0));
  noSchoolEl.addEventListener("change", syncRouteChecks);

  // ------------------------------------------------------------ generate
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  const fitOpt = () => (letterEl.checked ? "letter" : undefined);
  const plainOpt = () => plainEl.checked;
  const validOpt = () => validEl.checked;
  const stretchOpt = () => stretchEl.checked;
  const bwOpt = () => bwEl.checked;
  const noSourceOpt = () => noSourceEl.checked;
  const noIdsOpt = () => noIdsEl.checked;
  const bandOpt = () => bandEl.checked;

  // Edit mode font-size sliders (percent of the designed size)
  const SIZE_SLIDERS = [
    { key: "names", label: "Stop names", min: 85, max: 130 },
    { key: "minutes", label: "Minutes", min: 70, max: 140 },
    { key: "times", label: "Departure times", min: 70, max: 120 },
    { key: "title", label: "Title", min: 70, max: 130 },
  ];

  function addCard(cfg, firstRes) {
    const base = `${slug(cfg.routes.map((r) => r.label).join("-"))}-${cfg.stopId}`;
    const card = document.createElement("article");
    card.className = "poster-card";
    const label = cfg.routes.map((r) => r.label).join(" + ");
    card.innerHTML =
      `<div class="poster-bar"><span class="meta"></span>` +
      `<button type="button" data-act="edit" aria-pressed="false">Edit</button>` +
      `<button type="button" data-act="rotate" hidden></button>` +
      `<button type="button" class="primary" data-act="print">Print / Save as PDF</button>` +
      `<button type="button" data-act="svg">Download SVG</button>` +
      `<button type="button" data-act="html">Download HTML</button></div>` +
      `<div class="edit-panel" hidden>` +
      SIZE_SLIDERS.map(
        (s) =>
          `<label class="edit-size">${s.label} <input type="range" data-size="${s.key}" min="${s.min}" max="${s.max}" step="5" value="100" /> <output>100%</output></label>`
      ).join("") +
      `<div class="edit-actions"><button type="button" data-act="clear-uw">Clear UW marks</button>` +
      `<button type="button" data-act="reset-edits">Reset all edits</button></div>` +
      `<p class="edit-hint">Click a <b>departure time</b> to mark it as a trip that runs only while UW is in session, shown as (5:14) with an entry in the key ("Trip runs only when UW-Madison is in session"); ` +
      `Shift-click another time in the same table to mark or unmark everything in between. Downloads and printing include your edits.</p></div>` +
      `<div class="poster-sheet"></div>`;
    const metaEl = card.querySelector(".meta");
    const sheetEl = card.querySelector(".poster-sheet");
    const rotateEl = card.querySelector('[data-act="rotate"]');
    const panelEl = card.querySelector(".edit-panel");
    const editBtn = card.querySelector('[data-act="edit"]');
    let orientation; // undefined = portrait unless it cannot stand upright
    let curLandscape = false;
    // Edit mode: the user's own changes to this poster (kept while the page is open)
    const edits = { sizes: { names: 1, minutes: 1, times: 1, title: 1 }, uw: {} };
    let editing = false;
    let anchor = null; // last time box clicked, for Shift-click ranges

    const paint = (res) => {
      card.style.width = `min(100%, ${Math.round((res.width * 96) / 72)}px)`;
      const i = res.info;
      curLandscape = !!i.landscape;
      metaEl.textContent =
        `${label}, ${i.pageIn}${i.landscape ? " landscape" : ""}` +
        (i.scale < 0.999 ? `, shrunk to ${Math.round(i.scale * 100)}%` : "");
      sheetEl.innerHTML = res.svg;
      const svg = sheetEl.querySelector("svg");
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      // Fit-to-letter: always offer the other orientation, with what each would print at
      const can = i.otherScale != null;
      rotateEl.hidden = !can;
      if (can) {
        const here = Math.round(i.scale * 100);
        const there = Math.round(i.otherScale * 100);
        rotateEl.textContent = i.landscape
          ? `Rotate to portrait (${there}% instead of ${here}%)`
          : `Rotate to landscape (${there}% instead of ${here}%)`;
      }
    };
    const render = (extra) => Poster.render(cfg, Object.assign({ logo, fit: fitOpt(), orientation, plainTransfers: plainOpt(), validFromOnly: validOpt(), stretchLines: stretchOpt(), bw: bwOpt(), noSource: noSourceOpt(), noIds: noIdsOpt(), bandRoutes: bandOpt(), edits, editable: true }, extra || {}));
    paint(firstRes);
    // a rotated poster keeps its choice, and always offers the way back
    const showRotateBack = (res) => {
      const i = res.info;
      if (i.landscape && i.otherScale != null) {
        rotateEl.hidden = false;
        rotateEl.textContent = `Back to portrait (${Math.round(i.otherScale * 100)}% instead of ${Math.round(i.scale * 100)}%)`;
      }
    };

    const repaint = () => {
      const res = render();
      paint(res);
      showRotateBack(res);
    };
    // sliders re-render the poster a moment after the last movement
    let sizeTimer = 0;
    panelEl.addEventListener("input", (e) => {
      const key = e.target.dataset && e.target.dataset.size;
      if (!key) return;
      const out = e.target.parentNode.querySelector("output");
      out.textContent = `${e.target.value}%`;
      const prev = edits.sizes[key];
      edits.sizes[key] = Number(e.target.value) / 100;
      clearTimeout(sizeTimer);
      sizeTimer = setTimeout(() => {
        try {
          showErr("");
          repaint();
        } catch (err) {
          // too big to fit: put the slider back
          edits.sizes[key] = prev;
          e.target.value = Math.round(prev * 100);
          out.textContent = `${e.target.value}%`;
          showErr(`Cannot make that bigger: ${err.message || err}`);
        }
      }, 150);
    });
    panelEl.addEventListener("click", (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === "clear-uw") edits.uw = {};
      else if (act === "reset-edits") {
        edits.sizes = { names: 1, minutes: 1, times: 1, title: 1 };
        edits.uw = {};
        panelEl.querySelectorAll("[data-size]").forEach((r) => {
          r.value = 100;
          r.parentNode.querySelector("output").textContent = "100%";
        });
      } else return;
      anchor = null;
      showErr("");
      repaint();
    });
    // clicking a departure time while editing marks it as UW-session-only (Shift-click: a range)
    sheetEl.addEventListener("click", (ev) => {
      if (!editing) return;
      const el = ev.target.closest && ev.target.closest("[data-e]");
      if (!el) return;
      const key = el.getAttribute("data-e");
      try {
        if (!key.startsWith("uw:")) return;
        const [dj, bj, ij] = key.slice(3).split("|").map(Number);
        if (ev.shiftKey && anchor && anchor.d === dj && anchor.b === bj) {
          for (let i = Math.min(anchor.i, ij); i <= Math.max(anchor.i, ij); i++) {
            if (anchor.on) edits.uw[`${dj}|${bj}|${i}`] = 1;
            else delete edits.uw[`${dj}|${bj}|${i}`];
          }
        } else {
          const on = !edits.uw[key.slice(3)];
          if (on) edits.uw[key.slice(3)] = 1;
          else delete edits.uw[key.slice(3)];
          anchor = { d: dj, b: bj, i: ij, on };
        }
        showErr("");
        repaint();
      } catch (err) {
        showErr(err.message || String(err));
      }
    });

    card.querySelector(".poster-bar").addEventListener("click", async (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (!act) return;
      try {
        if (act === "edit") {
          editing = !editing;
          card.classList.toggle("editing", editing);
          panelEl.hidden = !editing;
          editBtn.textContent = editing ? "Done editing" : "Edit";
          editBtn.setAttribute("aria-pressed", String(editing));
          return;
        }
        if (act === "rotate") {
          orientation = curLandscape ? "portrait" : "landscape";
          const res = render();
          paint(res);
          showRotateBack(res);
          return;
        }
        const css = await embeddedFontCss();
        const full = render({ fontCss: css });
        full.svg = full.svg.replace(/ data-e="[^"]*"/g, ""); // the click targets are for the page only
        if (act === "svg") download(base + ".svg", full.svg, "image/svg+xml");
        else if (act === "html") download(base + ".html", Poster.htmlDocument(full, css), "text/html");
        else {
          const doc = Poster.htmlDocument(full, css).replace(
            "</body>",
            "<script>document.fonts.ready.then(function(){setTimeout(function(){window.print()},250)})<\/script></body>"
          );
          const url = URL.createObjectURL(new Blob([doc], { type: "text/html" }));
          const w = window.open(url, "_blank");
          if (!w) download(base + ".html", doc, "text/html");
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
      } catch (err) {
        showErr(err.message || String(err));
      }
    });
    outEl.appendChild(card);
  }
  function generate() {
    showErr("");
    const names = chosen();
    if (!selected || !names.length) return;
    outEl.innerHTML = "";
    let posters;
    try {
      posters = Adapter.build(ctx, selected.code, names, {
        merge: mergeEl.checked,
        excludeSchool: noSchoolEl.checked,
      });
    } catch (err) {
      showErr(err.message || String(err));
      return;
    }
    let made = 0;
    for (const cfg of posters) {
      try {
        addCard(cfg, Poster.render(cfg, { logo, fit: fitOpt(), plainTransfers: plainOpt(), validFromOnly: validOpt(), stretchLines: stretchOpt(), bw: bwOpt(), noSource: noSourceOpt(), noIds: noIdsOpt(), bandRoutes: bandOpt(), editable: true }));
        made++;
      } catch (err) {
        showErr(`${cfg.routes.map((r) => r.label).join(" + ")}: ${err.message || err}`);
      }
    }
    outEl.hidden = !made;
    if (made) outEl.scrollIntoView({ behavior: "smooth", block: "start" });

    const p = new URLSearchParams();
    p.set("stop", selected.code);
    p.set("route", names.join(","));
    if (!mergeEl.checked) p.set("merge", "0");
    if (!noSchoolEl.checked) p.set("school", "1");
    if (!letterEl.checked) p.set("letter", "0");
    if (!plainEl.checked) p.set("plain", "0");
    if (!validEl.checked) p.set("validfrom", "0");
    if (!stretchEl.checked) p.set("stretch", "0");
    if (!noIdsEl.checked) p.set("noids", "0");
    if (!bandEl.checked) p.set("bandroutes", "0");
    if (bwEl.checked) p.set("bw", "1");
    if (!noSourceEl.checked) p.set("nosource", "0");
    history.replaceState(null, "", "?" + p.toString());
  }
  goEl.addEventListener("click", generate);

  function openFromQuery() {
    const params = new URLSearchParams(location.search);
    const code = params.get("stop");
    if (!code) return;
    const stop = Search.findStop(pack.stops, code);
    if (!stop) return showErr(`No timetable data for stop ${code}.`);
    if (params.get("merge") === "0") mergeEl.checked = false;
    if (params.get("school") === "1") noSchoolEl.checked = false;
    if (params.get("letter") === "0") letterEl.checked = false;
    if (params.get("plain") === "0") plainEl.checked = false;
    if (params.get("validfrom") === "0") validEl.checked = false;
    if (params.get("stretch") === "0") stretchEl.checked = false;
    if (params.get("noids") === "0") noIdsEl.checked = false;
    if (params.get("bandroutes") === "0") bandEl.checked = false;
    if (params.get("bw") === "1") bwEl.checked = true;
    if (params.get("nosource") === "0") noSourceEl.checked = false;
    showPicked(stop);
    const route = params.get("route");
    if (route) {
      const want = new Set(route.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
      for (const input of routeInputs()) input.checked = want.has(input.dataset.route.toLowerCase());
      syncRouteChecks();
    }
    generate();
  }

  // ------------------------------------------------------------ boot
  showErr("Loading schedules\u2026");
  installFonts();
  Promise.all([loadGzip("data/pack.json.gz"), loadGzip("data/served.json.gz"), loadLogo()])
    .then(([p, served]) => {
      pack = p;
      ctx = Adapter.prepare(p, served);
      const f = served.feed;
      if (f) {
        const d = (s) => `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}`;
        $("foot-data").textContent = `Schedules from Madison Metro\u2019s public GTFS, valid ${d(f.feed_start_date)} \u2013 ${d(f.feed_end_date)}.`;
      }
      // the placeholder example is a different stop (picked at random from all of them) every visit
      if (pack.stops && pack.stops.length) {
        const ex = pack.stops[Math.floor(Math.random() * pack.stops.length)];
        qEl.placeholder = `${ex.code} or ${ex.name}`;
      }
      qEl.disabled = false;
      diceEl.disabled = false;
      showErr("");
      openFromQuery();
      if (!selected) qEl.focus();
    })
    .catch((e) => showErr(e.message || String(e)));
})();
