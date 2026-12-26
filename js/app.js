/* UI of the dbt Documentation Builder (runs entirely in the browser). */
(function () {
  "use strict";
  const D = window.DbtDoc;
  const P = D.project, X = D.exporters, G = D.graph, DF = D.diff, TG = D.testgen;
  const esc = X.esc;
  const I = D.i18n, T = I.t, Tn = I.tn, Tw = I.tw;
  const $ = (s, r) => (r || document).querySelector(s);

  const VIEWER = !!window.DbtDocData; // true inside an exported interactive HTML file
  const TABS = [["overview", "Overview"], ["sources", "Sources"], ["models", "Models & columns"], ["dag", "Model lineage"], ["column", "Column lineage"], ["final", "Sources → final models"], ["relations", "Relationships"], ["impact", "Impact analysis"], ["tests", "Test generator"], ["compare", "Compare versions"], ["export", "Export"]]; // labels go through T() when shown
  const TAB_GROUPS = [["Explore", ["overview", "sources", "models"]], ["Lineage", ["dag", "column", "final", "relations"]], ["Analyze", ["impact", "tests", "compare"]], ["Share", ["export"]]];
  const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    sources: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    models: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>',
    dag: '<circle cx="5" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="12" r="2"/><path d="M7 6c6 0 4 6 10 6M7 18c6 0 4-6 10-6"/>',
    column: '<path d="M4 6h5M4 12h5M4 18h5M9 6h3a4 4 0 0 1 4 4v4a4 4 0 0 0 4 4"/>',
    final: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    relations: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    impact: '<circle cx="12" cy="12" r="2"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>',
    compare: '<path d="M7 4v14M7 18l-3-3M7 18l3-3M17 20V6M17 6l-3 3M17 6l3 3"/>',
    export: '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"/>',
    tests: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  };
  let result = null, lineageCache = null, tgCache = null;
  const state = { srcSchema: "all", folder: "all", csvSep: ";", tag: "all", nameMode: "model", impactDir: null, lineageView: "names", tab: "overview", model: null, column: null, search: "", layer: "all", dagFocus: null, impactRel: null, impactCol: "" };

  /* ------------------------------------------------------------- helpers */
  const chip = (text, cls, attrs) => `<span class="chip ${cls || ""}" ${attrs || ""}>${esc(text)}</span>`;
  const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const layCls = (m) => (m && m.kind !== "seed" ? " lay-" + slug(m.layer) : m ? " lay-seeds" : "");
  const tableMode = () => state.nameMode === "table";
  const modelChip = (name) => { const m = result.modelMap.get(name); return m ? `<a class="chip" data-open-model="${esc(name)}" ${tableMode() && m.aliased ? `title="model: ${esc(name)}"` : ""}>${esc(tableMode() ? m.tableName : name).replace(/_/g, "_<wbr>")}</a>` : chip(name, "warn"); };
  const sourceLabel = (id) => { const s = result.sourceMap && result.sourceMap.get(id); return tableMode() && s ? `${s.source}.${s.identifier || s.table}` : id.replace(/^source:/, ""); };
  const sourceChip = (id) => chip(sourceLabel(id), "src");
  const nodeName = (n) => (tableMode() ? n.tableName || n.label : n.label);
  const anyAlias = () => result.models.some((m) => m.aliased) || result.sources.some((s) => s.identifier && s.identifier.toLowerCase() !== s.table.toLowerCase());
  const depText = (d) => X.depLabel(d);
  const kindSpan = (k) => `<span class="kind-${esc(k)}">${esc(I.kind(k))}</span>`;
  const relShort = (id) => String(id).replace(/^(model|source|ext):/, "");
  // a column whose SQL reads a column its input does not have (removed or renamed upstream)
  const missingText = (c) => (c.missing || []).map((x) => T("{col} is not a column of {inputs}", { col: `<code>${esc(x.ref)}</code>`, inputs: x.inputs.length ? x.inputs.map((i) => `<b>${esc(relShort(i))}</b>`).join(" / ") : T("any of its inputs") })).join("; ");
  const brokenNote = (c) => (c && c.missing && c.missing.length ? `<div class="broken-note"><b>${T("Broken lineage.")}</b> ${missingText(c)}. ${c.deps && c.deps.length ? T("The column was probably removed or renamed there: this model reads a column that no longer exists, so only part of its lineage is shown.") : T("The column was probably removed or renamed there: this model reads a column that no longer exists.")}</div>` : "");
  const leaves = (m, c) => result.trace(m, c).leaves;
  const leafChips = (m, c) => { const l = leaves(m, c); return l.length ? l.map((x) => chip(`${x.label}.${x.col}`, x.type === "source" ? "src" : "")).join("") : '<span class="k">-</span>'; };
  const csv = (headers, rows) => X.toCsv(headers, rows, { sep: state.csvSep === "tab" ? "\t" : state.csvSep });
  const allRows = () => lineageCache || (lineageCache = P.lineageRows(result, false));
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

  function download(name, text, type) {
    const blob = new Blob([/\.csv$/i.test(name) && typeof text === "string" ? "\ufeff" + text : text], { type: type || "text/plain;charset=utf-8" }); // BOM: Excel reads accents correctly
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ------------------------------------------------------------ file input */
  const IGNORE = /(^|\/)(dbt_packages|dbt_modules|node_modules|\.git|logs|venv|\.venv|__pycache__)\//;
  const WANT = /\.(sql|ya?ml|csv|md)$/i; // .md: {% docs %} blocks used by {{ doc() }} descriptions
  const DBT_JSON = /(^|\/)(manifest|catalog)\.json$|(^|\/)target\/sources\.json$/i;
  const inTarget = (p) => /(^|\/)target\//.test(p);
  const expandZips = (entries) => (window.DbtDoc.unzip ? window.DbtDoc.unzip.expandZips(entries) : entries);
  async function readFiles(entries, allowSnapshot) { // entries: [{path, file}]
    const progress = $("#progress");
    const out = [];
    const keep = entries.filter((e) => {
      if (IGNORE.test(e.path)) return false;
      if (DBT_JSON.test(e.path)) return e.file.size < 4e8;                 // manifest / catalog can be big
      if (allowSnapshot && /\.json$/i.test(e.path) && !inTarget(e.path)) return e.file.size < 2e8;
      return !inTarget(e.path) && WANT.test(e.path) && e.file.size < 3e6;  // never read target/compiled, target/run...
    });
    let i = 0;
    for (const e of keep) {
      const text = /\.csv$/i.test(e.path) ? await e.file.slice(0, 8192).text() : await e.file.text();
      out.push({ path: e.path, text });
      if (++i % 25 === 0) progress.textContent = T("Reading files… {i}/{n}", { i, n: keep.length });
    }
    return out;
  }

  async function walkEntry(entry, prefix, acc) {
    if (entry.isFile) { if (inTarget(prefix) && !DBT_JSON.test(prefix + entry.name)) return; await new Promise((res) => entry.file((f) => { acc.push({ path: prefix + entry.name, file: f }); res(); })); }
    else if (entry.isDirectory) {
      if (IGNORE.test(prefix + entry.name + "/")) return;
      if (inTarget(prefix + entry.name + "/") && /^(compiled|run)$/.test(entry.name)) return;
      const reader = entry.createReader();
      let batch;
      do { batch = await new Promise((res, rej) => reader.readEntries(res, rej)); for (const e of batch) await walkEntry(e, prefix + entry.name + "/", acc); } while (batch.length);
    }
  }

  // a project is open: messages about loading another one go in a notice above it, and the open project stays as it is
  const projectOpen = () => !$("#app").hidden && !!result;
  function loadNote(text, isError) {
    if (!projectOpen()) { $("#progress").textContent = text; return; }
    let n = $("#load-note");
    if (!n) { n = document.createElement("div"); n.id = "load-note"; n.setAttribute("role", "status"); $("#view").before(n); }
    n.className = "load-note" + (isError ? " err" : "");
    n.hidden = !text;
    n.innerHTML = text ? `<span>${esc(text)}${isError ? " " + T("The project already open is unchanged.") : ""}</span>${isError ? `<button type="button" class="btn ghost" aria-label="${esc(T("Close this message"))}">${T("Close")}</button>` : ""}` : "";
    const b = n.querySelector("button"); if (b) b.addEventListener("click", () => { n.hidden = true; });
  }
  async function loadFromEntries(entries) {
    loadNote(T("Reading files…"));
    let files;
    try { files = await readFiles(await expandZips(entries)); } catch (e) { loadNote(T("Could not read the archive: ") + Tw(e.message), true); return; }
    if (!files.some((f) => /\.sql$/i.test(f.path) || DBT_JSON.test(f.path))) { loadNote(T("No .sql file or manifest.json found. Select the dbt project folder or a .zip of it (the one with dbt_project.yml)."), true); return; }
    load(files, entriesLabel(entries));
  }

  function show(res) {
    result = res;
    lineageCache = null; sIndex = null; sFlat = []; tgCache = null; state.tgOn = false; state.tgSel = null; state.tgKinds = null; state.tgKeys = null; state.tgKOpen = null; state.tgKFoundOpen = false; state.tgNoSrc = false; { const gi = $("#gs-input"); if (gi) { gi.value = ""; $("#gs-panel").hidden = true; } }
    // open on a final dbt model that has columns (a snapshot or a select * with unknown columns is a poor first view)
    const firstFinal = result.models.find((m) => m.kind === "model" && m.isFinal && m.columns.length) || result.models.find((m) => m.isFinal && m.columns.length) || result.models.find((m) => m.isFinal) || result.models.find((m) => m.kind !== "seed");
    Object.assign(state, { srcSchema: "all", tab: "overview", model: firstFinal ? firstFinal.name : null, column: null, search: "", layer: "all", folder: "all", tag: "all", dagFocus: null, impactRel: null, impactCol: "" });
    $("#welcome").hidden = true; $("#app").hidden = false;
    $("#project-title").textContent = result.project.name;
    const tg = $("#name-toggle"); if (tg) { tg.hidden = !anyAlias(); $("#name-mode").value = state.nameMode; }
    paintMeta();
    document.body.classList.add("in-app");
    const share = $("#btn-share"); if (share && !VIEWER) share.hidden = !window.DbtDocAssets;
    buildTabs(); render();
    window.scrollTo(0, 0);
  }

  function paintMeta() {
    const st = result.stats;
    $("#project-meta").innerHTML = [[st.models, "model", "models"], st.sourceTables || !st.seeds ? [st.sourceTables, "source table", "source tables"] : null, st.seeds ? [st.seeds, "seed", "seeds"] : null, [st.columns, "column", "columns"]].filter(Boolean).map(([n, one, other]) => `<span><b>${n}</b>${Tn(n, one, other)}</span>`).join("");
  }
  function load(files, from) {
    loadNote(T("Analyzing…"));
    setTimeout(() => {
      try { show(Object.assign(P.analyze(files), { loadedFrom: from || "" })); loadNote(""); $("#progress").textContent = ""; rememberProject(); }
      catch (e) { console.error(e); loadNote(T("Could not analyze this project: ") + Tw(e.message), true); }
    }, 20);
  }

  /* ------------------------------------------------- recent projects (this browser only) */
  const R = () => (!VIEWER && window.DbtDoc && DbtDoc.recent && DbtDoc.recent.available() ? DbtDoc.recent : null);
  function rememberProject() {
    const r = R(); if (!r || !result || result.restoredAt) return;
    r.save(result, P.serialize, result.loadedFrom).then(() => paintRecent()).catch((e) => console.warn("Recent projects: could not save", e)); // best effort: a full or blocked storage must never break the tool
  }
  async function paintRecent() {
    const box = $("#recent"), r = R(); if (!box) return;
    if (!r) { box.hidden = true; return; }
    let items = []; try { items = await r.list(); } catch (e) { box.hidden = true; return; }
    const on = r.enabled();
    const when = (t) => new Date(t).toLocaleString(I.locale(), { dateStyle: "medium", timeStyle: "short" });
    box.hidden = false;
    box.innerHTML = `<h2>${T("Recent projects")}</h2>
      ${items.length ? `<ul class="recent-list">${items.map((x) => `<li><div class="rc-main"><b>${esc(x.name)}</b>${x.from ? ` <span class="k">(${esc(x.from)})</span>` : ""}<span class="k">${T("{m} models · {c} columns", { m: x.stats.models, c: x.stats.columns })}${x.dbtVersion ? " · dbt " + esc(x.dbtVersion) : ""} · ${esc(when(x.savedAt))}</span></div><div class="rc-act"><button type="button" class="btn" data-rc-open="${esc(x.id)}">${T("Open")}</button><button type="button" class="btn ghost" data-rc-del="${esc(x.id)}" aria-label="${esc(T("Forget {name}", { name: x.name }))}" title="${esc(T("Forget {name}", { name: x.name }))}">✕</button></div></li>`).join("")}</ul>`
        : `<p class="k">${on ? T("The projects you open will appear here.") : T("Remembering projects is turned off.")}</p>`}
      <div class="recent-foot"><label><input type="checkbox" id="rc-on" ${on ? "checked" : ""}> ${T("Remember projects in this browser")}</label>${items.length ? `<button type="button" class="btn ghost" id="rc-clear">${T("Forget all")}</button>` : ""}</div>
      <p class="k recent-note">${on ? T("Kept only in this browser, with the SQL code. Nothing is uploaded. Open the folder again to refresh a project. Turning this off forgets them.") : T("Off by default, because the copy keeps the SQL code in this browser. Turn it on to reopen your projects without loading them again.")}</p>`;
    box.querySelectorAll("[data-rc-open]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const e = await r.get(b.dataset.rcOpen); if (!e) throw new Error("missing");
        show(Object.assign(P.rehydrate(e.data), { loadedFrom: e.meta.from, restoredAt: e.meta.savedAt }));
        loadNote(T("Opened from the copy saved on {date}. Open the project again to refresh it.", { date: when(e.meta.savedAt) }));
      } catch (err) { console.error(err); b.disabled = false; b.textContent = T("Could not open"); }
    }));
    box.querySelectorAll("[data-rc-del]").forEach((b) => b.addEventListener("click", async () => { await r.remove(b.dataset.rcDel); paintRecent(); }));
    const clr = $("#rc-clear"); if (clr) clr.addEventListener("click", async () => { await r.clear(); paintRecent(); });
    $("#rc-on").addEventListener("change", async (e) => { // turning it off also forgets what was kept, so no code stays behind
      r.setEnabled(e.target.checked);
      if (!e.target.checked) { try { await r.clear(); } catch (err) { /* storage blocked: nothing to forget */ } }
      paintRecent();
    });
  }

  /* ---------------------------------------------------------------- tabs */
  function buildTabs() {
    const avail = new Map(TABS.filter(([id]) => !(VIEWER && id === "compare" && !result.diff)));
    $("#tabs").innerHTML = TAB_GROUPS.map(([g, ids]) => {
      const btns = ids.filter((id) => avail.has(id)).map((id) => `<button class="tab" role="tab" data-tab="${id}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${T(avail.get(id))}</button>`).join("");
      return btns ? `<div class="tabgroup">${T(g)}</div>${btns}` : "";
    }).join("");
  }
  function go(tab, patch) { Object.assign(state, patch || {}, { tab }); render(); }
  function render() {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === state.tab));
    const view = $("#view");
    ({ overview, sources, models, dag, column, final, relations, impact: impactTab, tests: testsTab, compare: compareTab, export: exportTab }[state.tab])(view);
    view.querySelectorAll("[data-open-model]").forEach((a) => a.addEventListener("click", () => go("models", { model: a.dataset.openModel })));
    const ovt = view.querySelector("#ov-tests"); if (ovt) ovt.addEventListener("click", () => go("tests", { tgOn: true }));
    view.querySelectorAll(".cards").forEach((c) => { const n = c.children.length; c.style.setProperty("--cols", n <= 5 ? n : n % 5 === 0 ? 5 : n % 4 === 0 ? 4 : n % 3 === 0 ? 3 : 5); }); // balanced rows of figures
  }

  /* ------------------------------------------------------------ overview */
  function bars(obj) {
    const max = Math.max(1, ...Object.values(obj));
    return Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="bar"><span>${esc(k)}</span><i class="lay-${slug(k)}" style="width:${Math.max(6, (v / max) * 220)}px"></i><b>${v}</b></div>`).join("");
  }
  const typeGaps = () => result.models.some((m) => m.kind !== "seed" && m.columns.some((c) => !c.dataType));
  function tagsFreshnessPanel() {
    const s = result.stats, tg = s.tagsCount || {}, fr = s.freshnessByStatus || {};
    const parts = [];
    if (Object.keys(tg).length) parts.push(`<div class="panel"><h3 style="margin-top:0">${T("Models by tag")}</h3>${bars(tg)}</div>`);
    if (result.sources.some((x) => x.freshness || x.freshnessResult)) parts.push(`<div class="panel"><h3 style="margin-top:0">${T("Source freshness")}</h3><p>${T("Thresholds defined on {a} of {b} source tables.", { a: `<b>${s.sourcesWithFreshness || 0}</b>`, b: result.sources.length })}</p>${Object.keys(fr).length ? bars(fr) : `<p class="k">${VIEWER ? T("No freshness results were loaded.") : T("Thresholds only. Run <code>dbt source freshness</code> and load the folder with <code>target/sources.json</code> to see the last load time and status of each source.")}</p>`}</div>`);
    return parts.length ? `<div class="grid2" style="margin:12px 0">${parts.join("")}</div>` : "";
  }
  const hasCatalog = () => !!(result.precision && result.precision.catalog);
  function typeNote(cols) {
    const missing = cols.filter((c) => !c.dataType).length;
    if (!missing) return "";
    if (VIEWER) return `<p class="k" style="margin:4px 0 8px">${T("{n} column(s) have no type: it was not available when this documentation was generated.", { n: missing })}</p>`;
    return `<p class="k" style="margin:4px 0 8px">${T("{n} column(s) have no type.", { n: missing })} ${hasCatalog() ? T("Types are filled when they come from a cast, a declared data_type, the catalog or a direct copy of a typed column; computed columns without a cast stay empty.") : T("Types may be incomplete: please run <code>dbt docs generate</code> and load the project folder with its <code>target/</code> folder (catalog.json) to get the real types from your warehouse.")}</p>`;
  }
  function precisionBox() {
    const p = result.precision;
    if (!p || !p.manifest) return VIEWER ? "" : `<div class="panel" style="margin:12px 0"><b>${T("Precision tip.")}</b> <span class="k">${T("This analysis reads your SQL files directly. For exact results (macros resolved, real column types) add <code>target/manifest.json</code> and <code>target/catalog.json</code> to the project folder: run <code>dbt docs generate</code> once, then load the folder again.")}</span></div>`;
    return `<div class="panel" style="margin:12px 0"><b>${T("Analysis precision.")}</b> <span class="k">${T("dbt manifest{v} used: {n} model(s) read from dbt's compiled SQL", { v: p.version ? " (dbt " + esc(p.version) + ")" : "", n: p.compiledModels })}${p.rawModels ? T(", {n} from their raw SQL", { n: p.rawModels }) : ""}. ${p.catalog ? T("catalog.json read: {a} model/seed/snapshot table(s) and {b} source table(s); {c} of {d} sources have column types.", { a: p.catalogNodes, b: p.catalogSources, c: p.sourcesTyped, d: p.sourcesTotal }) + (p.catalogSources === 0 ? " " + T("<b>The catalog contains no source</b>: dbt could not read your source tables (table missing, no permission for the dbt role, or <code>dbt docs generate</code> run with --select).") : "") + (typeGaps() ? " " + T("Columns still without a type are computed (no cast) or unknown to the warehouse metadata.") : "") : T("No catalog.json found: types may be incomplete. Please run <code>dbt docs generate</code> to get the real column types and the columns of sources.")}</span></div>`;
  }
  /* what the project says about dbt itself: the version that built the manifest, the version the project requires, the adapter */
  function dbtInfoBar() {
    const pr = result.project || {}, p = result.precision || {};
    const actual = p.version || "", need = pr.dbtRequire || "", adapter = p.adapter || pr.adapter || "";
    const item = (label, value, note) => `<div class="pi"><span class="k">${T(label)}</span><b>${esc(value)}</b>${note ? `<span class="k">${T(note)}</span>` : ""}</div>`;
    const parts = [];
    if (actual) parts.push(item("dbt version", actual, "read from manifest.json"));
    if (need) parts.push(item("Required by the project", need, "dbt_project.yml"));
    if (adapter) parts.push(item("Adapter", adapter));
    if (pr.profile) parts.push(item("Profile", pr.profile));
    if (!actual) parts.unshift(`<div class="pi"><span class="k">${T("dbt version")}</span><b class="na">${T("not available")}</b><span class="k">${VIEWER ? "" : T("Add target/manifest.json to the project to read it.")}</span></div>`);
    return `<div class="pinfo">${parts.join("")}</div>`;
  }
  function overview(v) {
    const s = result.stats;
    const card = (n, l) => `<div class="card"><b>${n}</b><span>${T(l)}</span></div>`;
    const cov = (label, a, b) => b ? `<div>${esc(T(label))}: <b>${a}/${b}</b> (${pct(a, b)}%)<div class="meter"><i style="width:${pct(a, b)}%"></i></div></div>` : `<div>${esc(T(label))}: <span class="k">${T("none declared")}</span></div>`; // 0/0 is not 0%
    const real = result.models.filter((m) => m.kind !== "seed");
    const warnList = [...result.warnings.map((w) => ["project", w])];
    real.forEach((m) => m.warnings.forEach((w) => warnList.push([m.name, w])));
    v.innerHTML = `
      ${dbtInfoBar()}
      <div class="cards">
        ${card(s.models, "dbt models")}${s.sourceTables || !s.seeds ? card(s.sourceTablesUsed + " / " + s.sourceTables, "source tables used / declared") : card(0, "source tables: the models read seeds instead")}${card(s.columns, "columns in models")}
        ${card(s.finalModels, "final models")}${card(s.maxDepth, "longest chain (models)")}${card(s.edges, "dependencies")}
        ${card(s.tests, s.tests === 1 ? "test" : "tests")}${card(s.seeds, s.seeds === 1 ? "seed" : "seeds")}${card(s.snapshots, s.snapshots === 1 ? "snapshot" : "snapshots")}${card(s.relationships, "join relationships")}
      </div>
      <div class="grid2">
        <div class="panel"><h3 style="margin-top:0">${T("Models by layer")}</h3>${bars(s.byLayer)}<h3>${T("Models by materialization")}</h3>${bars(s.byMaterialization)}${s.byIncrementalStrategy && Object.keys(s.byIncrementalStrategy).length ? `<h3>${T("Incremental models by strategy")}</h3>${bars(s.byIncrementalStrategy)}` : ""}</div>
        <div class="panel"><h3 style="margin-top:0">${T("Documentation coverage")}</h3>
          ${cov(s.snapshots ? "Models and snapshots with a description" : "Models with a description", s.modelsDocumented, s.models + s.snapshots)}${cov("Columns with a description", s.columnsDocumented, s.columns)}
          ${cov(s.snapshots ? "Models and snapshots with at least one test" : "Models with at least one test", s.models + s.snapshots - s.modelsWithoutTests.length, s.models + s.snapshots)}
          ${cov("Source tables used", s.sourceTablesUsed, s.sourceTables)}</div>
        <div class="panel"><h3 style="margin-top:0">${T("Most impactful models (downstream count)")}</h3>
          <table><tbody>${s.topDownstream.map((x) => `<tr><td>${modelChip(x.name)}</td><td>${Tn(x.n, "{n} model depends on it", "{n} models depend on it")}</td></tr>`).join("") || `<tr><td class="k">${T("No dependencies")}</td></tr>`}</tbody></table></div>
        <div class="panel"><h3 style="margin-top:0">${T("Models with the most inputs")}</h3>
          <table><tbody>${s.topUpstream.map((x) => `<tr><td>${modelChip(x.name)}</td><td>${Tn(x.n, "{n} input", "{n} inputs")}</td></tr>`).join("")}</tbody></table></div>
      </div>
      ${testsAlert()}
      ${precisionBox()}
      ${tagsFreshnessPanel()}
      ${s.sourceTablesUnused ? `<h3>${T("Source tables declared but not used")}</h3><p>${result.sources.filter((x) => !x.usedBy.length).map((x) => chip(`${x.source}.${x.table}`, "src")).join("")}</p>` : ""}
      ${warnList.length ? `<h3>${T("Things to review ({n})", { n: warnList.length })}</h3><div class="warnbox"><ul>${warnList.slice(0, 60).map(([m, w]) => `<li>${m === "project" ? "" : `<b>${esc(m)}</b>: `}${esc(Tw(w))}</li>`).join("")}</ul>${warnList.length > 60 ? "…" : ""}</div>` : ""}`;
  }

  /* ------------------------------------------------------------- sources */
  const humanAge = (sec) => { const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return d ? T("{d} d {h} h", { d, h }) : h ? `${h} h ${m} min` : `${m} min`; };
  function freshCell(s) {
    const f = s.freshness, r = s.freshnessResult;
    if (!f && !r) return '<span class="k">-</span>';
    const out = [];
    if (f) out.push(T("warn after {w} · error after {e}", { w: `<b>${esc(f.warnAfter || "-")}</b>`, e: `<b>${esc(f.errorAfter || "-")}</b>` }));
    const fld = (f && f.loadedAtField) || s.loadedAtField; if (fld) out.push(`loaded_at_field: <code>${esc(fld)}</code>`);
    if (f && f.filter) out.push(`filter: <code>${esc(f.filter)}</code>`);
    if (r) out.push(`<span class="${r.status === "pass" ? "kind-direct" : r.status === "warn" ? "kind-expression" : "kind-aggregation"}"><b>${esc(r.status || "?")}</b></span>${r.maxLoadedAt ? " · " + T("last load") + " " + esc(new Date(r.maxLoadedAt).toLocaleString(I.locale())) : ""}${r.ageSeconds != null ? " (" + T("{age} ago", { age: humanAge(r.ageSeconds) }) + ")" : ""}`);
    return out.join("<br>");
  }
  function sources(v) {
    const pr = result.precision || {};
    const hasFresh = result.sources.some((s) => s.freshness || s.freshnessResult), hasSrcTags = result.sources.some((s) => (s.tags || []).length);
    const srcNote = result.sources.length && !result.sources.some((s) => s.columns.some((c) => c.dataType)) ? `<div class="panel" style="margin:8px 0"><span class="k">${T("No source column has a type.")} ${VIEWER ? T("It was not available when this documentation was generated.") : (pr.catalog ? (pr.catalogSources === 0 ? T("catalog.json was read but contains no source: dbt could not describe your source tables (table missing, no permission for the dbt role, or dbt docs generate run with --select).") : T("catalog.json has sources, but none matched the sources of this project.")) : T("Add <code>data_type</code> to the source columns in the YAML, or run <code>dbt docs generate</code> (without --select) and load the folder with its <code>target/</code> folder (catalog.json)."))}</span></div>` : "";
    const seeds = result.models.filter((m) => m.kind === "seed");
    if (!result.sources.length) { v.innerHTML = `<div class="panel"><b>${T("No source table is declared in this project.")}</b><p class="k">${seeds.length ? T("Its models read {seeds} instead (CSV files loaded by <code>dbt seed</code>):", { seeds: plural(seeds.length, "seed") }) + " " + seeds.map((m) => modelChip(m.name)).join("") : T("Its models read no source() table.")}</p></div>`; return; }
    const schemaOf = (x) => x.schema || "";
    const counts = new Map(); result.sources.forEach((x) => counts.set(schemaOf(x), (counts.get(schemaOf(x)) || 0) + 1));
    if (state.srcSchema !== "all" && !counts.has(state.srcSchema === "__none__" ? "" : state.srcSchema)) state.srcSchema = "all";
    const shown = state.srcSchema === "all" ? result.sources : result.sources.filter((x) => schemaOf(x) === (state.srcSchema === "__none__" ? "" : state.srcSchema));
    const schemaBar = counts.size > 1 ? `<div class="toolbar"><label>${T("Schema")} <select id="s-schema"><option value="all">${T("All schemas")} (${result.sources.length})</option>${[...counts].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => `<option value="${esc(k || "__none__")}" ${state.srcSchema === (k || "__none__") ? "selected" : ""}>${esc(k || T("(no schema)"))} (${n})</option>`).join("")}</select></label><span class="k">${T("{a} of {b} source tables", { a: shown.length, b: result.sources.length })}</span></div>` : "";
    v.innerHTML = `${srcNote}${schemaBar}<p class="k">${T("Every source table read by the project, the models that read it and the columns they use. Columns come from your YAML and from the SQL (including columns reached through SELECT *).")}</p>
      <div class="tablewrap"><table><thead><tr><th>${T("Source table")}</th><th>${T("Declared")}</th><th>${T("Used by models")}</th><th>${T("Columns used ({n})", { n: shown.reduce((a, s) => a + s.usedColumns.length, 0) })}</th>${hasFresh ? `<th>${T("Freshness")}</th>` : ""}${hasSrcTags ? `<th>${T("Tags")}</th>` : ""}<th>${T("Description")}</th></tr></thead><tbody>
      ${shown.map((s) => `<tr><td><b>${esc(s.source)}.${esc(s.table)}</b><div class="k">${esc([s.database, s.schema].filter(Boolean).join("."))}</div>${s.identifier && s.identifier.toLowerCase() !== s.table.toLowerCase() ? `<div class="k">${T("table name:")} <b>${esc(s.identifier)}</b></div>` : ""}${s.seed ? `<div class="k">${T("loaded by seed {seed} (same table name)", { seed: modelChip(s.seed) })}</div>` : ""}</td><td>${s.declared ? T("yes") : `<span class="kind-aggregation">${T("no")}</span>`}</td>
      <td>${s.usedBy.map(modelChip).join("") || `<span class="k">${T("unused")}</span>`}</td><td>${s.usedColumns.map((c) => { const sc = s.columns.find((x) => x.name === c); return chip(sc && sc.dataType ? `${c} · ${sc.dataType}` : c); }).join("") || '<span class="k">-</span>'}${s.columns.length ? `<details style="margin-top:6px"><summary class="k">${T("All known columns ({n})", { n: s.columns.length })}${s.columns.some((c) => c.dataType) ? "" : T(", no type available")}</summary>${s.columns.map((c) => chip(c.dataType ? `${c.name} · ${c.dataType}` : c.name, s.usedColumns.includes(c.name) ? "src" : "")).join("")}</details>` : ""}</td>${hasFresh ? `<td>${freshCell(s)}</td>` : ""}${hasSrcTags ? `<td>${(s.tags || []).map((t) => chip(t)).join("") || '<span class="k">-</span>'}</td>` : ""}<td>${esc(s.description)}</td></tr>`).join("")}
      </tbody></table></div>`;
    const ss = $("#s-schema"); if (ss) ss.addEventListener("change", (e) => { state.srcSchema = e.target.value; render(); });
  }

  /* -------------------------------------------------------------- models */
  function models(v) {
    const layers = ["all", ...new Set(result.models.map((m) => m.layer))];
    const q = state.search.toLowerCase();
    const allTags = [...new Set(result.models.flatMap((m) => m.tags || []))].sort();
    if (state.tag !== "all" && !allTags.includes(state.tag)) state.tag = "all";
    // folders: every folder and sub-folder that holds models (choosing "staging" also lists staging/sap...)
    const folderSet = new Set();
    result.models.forEach((m) => { const parts = String(m.folder || "").split("/").filter(Boolean); parts.forEach((_, i) => folderSet.add(parts.slice(0, i + 1).join("/"))); });
    const allFolders = [...folderSet].sort();
    if (state.folder !== "all" && !folderSet.has(state.folder)) state.folder = "all";
    const inFolder = (m) => state.folder === "all" || m.folder === state.folder || String(m.folder || "").startsWith(state.folder + "/");
    const list = result.models.filter((m) => (state.layer === "all" || m.layer === state.layer) && (state.tag === "all" || (m.tags || []).includes(state.tag)) && inFolder(m) && (!q || m.name.toLowerCase().includes(q)));
    const cur = result.modelMap.get(state.model);
    const m = (cur && list.includes(cur) ? cur : list[0]) || cur; // the detail follows the filters
    v.innerHTML = `<div class="split"><div>
        <div class="toolbar"><input type="search" id="m-search" placeholder="${esc(T("Search model…"))}" value="${esc(state.search)}" style="flex:1 1 100%;min-width:0" />
        <select id="m-layer">${layers.map((l) => `<option value="${esc(l)}" ${l === state.layer ? "selected" : ""}>${esc(l === "all" ? T("all") : l)}</option>`).join("")}</select>
        ${allFolders.length > 1 ? `<select id="m-folder" title="${esc(T("Filter by folder"))}"><option value="all">${T("all folders")}</option>${allFolders.map((f) => `<option value="${esc(f)}" ${f === state.folder ? "selected" : ""}>${esc(f.split("/").length > 1 ? "\u00a0\u00a0".repeat(f.split("/").length - 1) + f.split("/").pop() : f)}</option>`).join("")}</select>` : ""}
        ${allTags.length ? `<select id="m-tag" title="${esc(T("Filter by tag"))}"><option value="all">${T("all tags")}</option>${allTags.map((t) => `<option value="${esc(t)}" ${t === state.tag ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>` : ""}</div>
        <div class="list">${list.map((x) => `<button data-m="${esc(x.name)}" class="${m && x.name === m.name ? "active" : ""}">${esc(x.name)}<small>${x.aliased ? "alias " + esc(x.tableName) + " · " : ""}${x.kind !== "seed" ? "↑" + (x.transitiveUpstream || 0) + " " + T("up") + " · ↓" + (x.transitiveDownstream || 0) + " " + T("down") + " · " : ""}${esc(x.kind === "model" ? x.layer + " · " + x.materialization + (x.incremental && x.incremental.effective ? " (" + x.incremental.effective + ")" : "") : x.kind)} · ${x.columns.length} ${T("cols")}${x.isFinal ? " · " + T("final") : ""}</small></button>`).join("") || `<div class="empty">${T("No model")}</div>`}</div></div>
      <div id="m-detail">${m ? modelDetail(m) : `<div class="empty">${T("Select a model")}</div>`}</div></div>`;
    v.querySelectorAll(".sqlcopy").forEach((b) => b.addEventListener("click", async () => {
      const pane = [...b.closest(".sqlbox").querySelectorAll("pre[data-pane]")].find((x) => !x.hidden);
      const text = pane ? pane.textContent : "";
      let done = false;
      try { await navigator.clipboard.writeText(text); done = true; } catch (e) { /* not a secure page (file://): use the old way below */ }
      if (!done) {
        const ta = document.createElement("textarea"); ta.value = text; ta.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(ta); ta.select();
        try { done = document.execCommand("copy"); } catch (e) { done = false; }
        ta.remove();
      }
      const old = b.dataset.label || (b.dataset.label = b.textContent);
      b.textContent = done ? T("Copied") : T("Copy failed: select the code and press Ctrl+C");
      b.classList.toggle("ok", done);
      clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = old; b.classList.remove("ok"); }, 2000);
    }));
    v.querySelectorAll(".sqltabs button").forEach((b) => b.addEventListener("click", () => {
      const box = b.closest(".sqlbox");
      box.querySelectorAll(".sqltabs button").forEach((x) => x.classList.toggle("on", x === b));
      box.querySelectorAll("pre[data-pane]").forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.sql; });
    }));
    $("#m-search").addEventListener("input", (e) => { state.search = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#m-search"); i.focus(); i.setSelectionRange(pos, pos); });
    $("#m-layer").addEventListener("change", (e) => { state.layer = e.target.value; render(); });
    const fd = $("#m-folder"); if (fd) fd.addEventListener("change", (e) => { state.folder = e.target.value; render(); });
    const tg = $("#m-tag"); if (tg) tg.addEventListener("change", (e) => { state.tag = e.target.value; render(); });
    v.querySelectorAll(".list button").forEach((b) => b.addEventListener("click", () => { state.model = b.dataset.m; render(); }));
    v.querySelectorAll("[data-trace]").forEach((r) => r.addEventListener("click", () => go("column", { model: m.name, column: r.dataset.trace })));
  }

  const sqlColor = (sql) => (DbtDoc.sqlhl ? DbtDoc.sqlhl.highlight(sql) : esc(sql));
  function modelDetail(m) {
    const inputs = m.upstream.map(modelChip).join("") + m.upstreamSources.map(sourceChip).join("");
    const cols = m.kind === "seed"
      ? `<table><thead><tr><th>${T("Column")}</th></tr></thead><tbody>${m.columns.map((c) => `<tr><td>${esc(c.name)}</td></tr>`).join("")}</tbody></table>`
      : `<div class="tablewrap"><table><thead><tr><th>${T("Column")}</th><th>${T("Type")}</th><th>${T("Transformation")}</th><th>${T("Expression")}</th><th>${T("Direct parents")}</th><th>${T("Source columns")}</th><th>${T("Tests")}</th><th>${T("Description")}</th></tr></thead><tbody>
        ${m.columns.map((c) => `<tr class="click" data-trace="${esc(c.name)}" title="${esc(T("Click to trace this column"))}"><td><b>${esc(c.name)}</b>${c.origin !== "sql" ? ` <span class="pill">${c.origin}</span>` : ""}</td><td title="${esc(c.dataType ? (c.typeOrigin ? T("type from:") + " " + c.typeOrigin : "") : T("Type not provided"))}">${c.dataType ? esc(c.dataType) : '<span class="k">–</span>'}${c.typeOrigin === "inherited" ? ' <span class="k">↑</span>' : ""}</td><td>${kindSpan(c.kind)}</td>
        <td><code>${esc((c.expr || "").slice(0, 140))}</code></td><td>${c.deps.map((d) => chip(depText(d), d.ambiguous ? "warn" : "")).join("") || '<span class="k">-</span>'}</td><td>${leafChips(m.name, c.name)}</td>
        <td>${(c.tests || []).map((t) => chip(t.name)).join("")}</td><td>${esc(c.description)}</td></tr>`).join("")}</tbody></table></div>`;
    return `<h3 style="margin-top:0">${esc(m.name)} <span class="pill">${esc(m.kind)}</span>${m.layer !== m.kind + "s" ? ` <span class="pill">${esc(m.layer)}</span>` : ""}${m.materialization !== m.kind ? ` <span class="pill">${esc(m.materialization)}</span>` : ""}${m.incremental ? ` <span class="pill" title="incremental_strategy">${esc(m.incremental.effective || T("default strategy"))}${m.incremental.isDefault && m.incremental.effective ? " " + T("(default)") : ""}</span>` : ""}${m.isFinal ? ` <span class="pill" style="color:var(--green)">${T("final")}</span>` : ""}</h3>
      <p class="k">${esc(m.path)}</p>${(m.tags || []).length ? `<p style="margin:6px 0">${T("Tags:")} ${m.tags.map((t) => chip(t)).join("")}</p>` : ""}${tableLine(m)}${incrementalBox(m)}${m.description ? `<p>${esc(m.description)}</p>` : ""}
      <p><b>${T("Built from")}</b> <span class="k">(${T("{a} direct · {b} model(s) and {c} source table(s) in total", { a: m.upstream.length + m.upstreamSources.length, b: m.transitiveUpstream || 0, c: m.upstreamSourceCount || 0 })})</span>: ${inputs || '<span class="k">0</span>'}<br><b>${T("Used by")}</b> <span class="k">(${T("{a} direct · {b} model(s) in total", { a: m.downstream.length, b: m.transitiveDownstream || 0 })})</span>: ${m.downstream.map(modelChip).join("") || `<span class="k">${m.kind === "seed" ? T("0 (no model reads it)") : T("0 (final model)")}</span>`}${seedSourceNote(m)}</p>
      ${m.warnings.length ? `<div class="warnbox"><ul>${m.warnings.map((w) => `<li>${esc(Tw(w))}</li>`).join("")}</ul></div>` : ""}
      <h3>${T("Columns ({n})", { n: m.columns.length })}</h3>${typeNote(m.columns)}${cols}
      ${m.joins.length ? `<h3>${T("How this model joins its inputs")}</h3><div class="tablewrap"><table><thead><tr><th>${T("Join")}</th><th>${T("With")}</th><th>${T("Left side")}</th><th>${T("Right side")}</th></tr></thead><tbody>${m.joins.map((j) => `<tr><td>${esc(j.type)}</td><td>${esc(j.table)}</td><td>${esc(j.left.text)}</td><td>${esc(j.right.text)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${m.sql ? `<details class="sqlbox"><summary>${T("Show SQL")}</summary><div class="sqlbar">${m.compiledSql ? `<div class="sqltabs" role="tablist"><button type="button" class="on" data-sql="src">${T("Source (with Jinja)")}</button><button type="button" data-sql="cmp">${T("Compiled by dbt")}</button></div>` : ""}<button type="button" class="sqlcopy" title="${esc(T("Copy the code shown"))}">${T("Copy code")}</button></div><pre class="sql" data-pane="src">${sqlColor(m.sql)}</pre>${m.compiledSql ? `<pre class="sql" data-pane="cmp" hidden>${sqlColor(m.compiledSql)}</pre>` : (VIEWER || !result.precision || result.precision.manifest ? "" : `<p class="k">${T("Add target/manifest.json to the project to also see the code compiled by dbt.")}</p>`)}</details>` : ""}`;

  }

  const STRATEGY_TEXT = {
    merge: "rows are matched on the unique key: existing rows are updated, new rows are inserted",
    append: "new rows are only added at the end; existing rows are never updated or deleted",
    "delete+insert": "rows whose unique key is in the new data are deleted, then the new rows are inserted",
    insert_overwrite: "the partitions present in the new data are replaced entirely",
    microbatch: "the data is processed in time batches, each batch replacing its own time window",
    replace_where: "rows matching a predicate are replaced by the new rows",
  };
  function tableLine(m) {
    if (m.kind === "seed" && !m.aliased) return "";
    const full = m.relationName || [m.database, m.schema, m.tableName].filter(Boolean).join(".") || m.tableName;
    return `<p style="margin:6px 0">${T("Table in the warehouse:")} <code>${esc(full)}</code>${m.aliased ? ` <span class="pill" title="config alias">${T("alias · differs from the model name")}</span>` : ` <span class="k">${T("(same as the model name)")}</span>`}${!m.relationName && !m.schema ? ` <span class="k">· ${T("schema/database come from your profile and are not known here (add target/manifest.json)")}</span>` : ""}</p>`;
  }
  function incrementalBox(m) {
    const i = m.incremental; if (!i) return "";
    const st = i.effective;
    const what = T(st ? (STRATEGY_TEXT[st] || "custom or adapter-specific strategy") : "not set in the project, so the adapter's default strategy applies");
    const noKey = !m.uniqueKey && (st === "merge" || st === "delete+insert");
    return `<div class="panel" style="margin:8px 0"><b>${T("Incremental model")}</b> · ${T("strategy:")} <b>${esc(st || T("default"))}</b>${i.isDefault && st ? " " + T("(not set, adapter default)") : ""} · ${T("unique key:")} <b>${esc(m.uniqueKey || T("none"))}</b>${i.onSchemaChange ? ` · on_schema_change: <b>${esc(i.onSchemaChange)}</b>` : ""}<br><span class="k">${esc(what)}.${noKey ? " " + T("No unique key is set, so this behaves like an append: duplicates are possible.") : ""}</span></div>`;
  }

  /* ----------------------------------------------------------- model DAG */
  function displayLayers() {
    const memo = new Map();
    const lay = (name) => {
      if (memo.has(name)) return memo.get(name);
      const m = result.modelMap.get(name);
      if (!m || m.kind === "seed") { memo.set(name, 0); return 0; }
      memo.set(name, 1);
      const up = m.upstream.map((u) => (result.modelMap.has(u) ? lay(u) : 0));
      const l = Math.max(0, ...up) + 1;
      memo.set(name, l); return l;
    };
    result.models.forEach((m) => lay(m.name));
    return memo;
  }
  function dag(v) {
    const lays = displayLayers();
    const focus = state.dagFocus;
    let keep = null;
    if (focus && result.modelMap.has(focus)) {
      keep = new Set(["model:" + focus]);
      const up = (id) => result.edges.filter((e) => e.to === id).forEach((e) => { if (!keep.has(e.from)) { keep.add(e.from); up(e.from); } });
      const down = (id) => result.edges.filter((e) => e.from === id).forEach((e) => { if (!keep.has(e.to)) { keep.add(e.to); down(e.to); } });
      up("model:" + focus); down("model:" + focus);
    }
    const nodes = [];
    result.sources.forEach((s) => { if ((!keep || keep.has(s.id)) && (s.usedBy.length || !keep)) nodes.push({ id: s.id, label: sourceLabel(s.id), layer: 0, cls: "n-source" }); });
    result.models.forEach((m) => { if (!keep || keep.has("model:" + m.name)) nodes.push({ id: "model:" + m.name, label: tableMode() ? m.tableName : m.name, sub: m.kind === "seed" ? "seed" : m.layer + " · " + m.materialization, layer: m.kind === "seed" && (m.feedsSources || []).length ? -1 : lays.get(m.name), cls: (m.kind === "seed" ? "n-seed" : m.isFinal ? "n-final" : "") + layCls(m) }); });
    const ids = new Set(nodes.map((n) => n.id));
    const edges = result.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
    v.innerHTML = `<div class="toolbar"><label>${T("Focus on a model (its upstream and downstream only):")} <select id="d-focus"><option value="">${T("Whole project")}</option>${result.models.map((m) => `<option value="${esc(m.name)}" ${m.name === focus ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
      <span class="k">${T("Click a node to highlight its lineage, double-click the background to reset.")}</span></div>
      <div class="legend"><span><i class="sw" style="background:var(--c-src)"></i>${T("source table")}</span><span><i class="sw" style="background:var(--c-stg)"></i>staging</span><span><i class="sw" style="background:var(--c-int)"></i>intermediate</span><span><i class="sw" style="background:var(--c-mrt)"></i>marts</span><span><i class="sw" style="background:var(--c-seed)"></i>seed</span><span><b style="border-color:var(--c-mrt)"></b>${T("final model")}</span></div>
      <div class="graphbox" id="dag-box"></div><p id="dag-info" class="k"></p>`;
    $("#d-focus").addEventListener("change", (e) => { state.dagFocus = e.target.value || null; render(); });
    G.render($("#dag-box"), nodes, edges, {
      selected: focus ? "model:" + focus : null,
      onSelect: (id) => {
        const m = id.startsWith("model:") ? result.modelMap.get(id.slice(6)) : null;
        $("#dag-info").innerHTML = m ? `<b>${esc(m.name)}</b>: ${T("{a} columns · built from {b} input(s) · used by {c} model(s)", { a: m.columns.length, b: m.upstream.length + m.upstreamSources.length, c: m.downstream.length })} · <a class="chip" data-open-model="${esc(m.name)}">${T("open details")}</a>` : esc(id.replace(/^source:/, ""));
        $("#dag-info").querySelectorAll("[data-open-model]").forEach((a) => a.addEventListener("click", () => go("models", { model: a.dataset.openModel })));
      },
    });
  }

  /* ------------------------------------------------------ column lineage */
  /* "Paths from the sources": one route per source column, drawn as steps (table, column, type) joined by arrows that name the transformation */
  /* "Where this column comes from": a plain-language summary, the computation if there is one, then the journey of each source column step by step */
  const KIND_LABEL = { broken: "Broken (input column not found)", window: "Window function", expression: "Expression", macro: "dbt macro", aggregation: "Aggregation", cast: "Cast", union: "Union of several queries", constant: "Constant value", subquery: "Subquery", unknown: "Computation not analysed" };
  const KIND_VERB = { broken: "Reads a column that no longer exists", direct: "Copied as is", rename: "Renamed", aggregation: "Aggregated", window: "Window function", expression: "Computed", macro: "Computed by a dbt macro", cast: "Converted (cast)", union: "Combined from several queries", constant: "Set to a fixed value", subquery: "Computed in a subquery", unknown: "Transformed" };
  const PLAIN = /^(direct|rename)$/;
  const cap = (t) => String(t || "").charAt(0).toUpperCase() + String(t || "").slice(1);
  const oneLine = (t) => esc(String(t || "").replace(/\s+/g, " ").trim());
  const plural = (n, w) => Tn(n, "{n} " + w, "{n} " + w + "s");
  const kindLabel = (k) => (KIND_LABEL[k] ? T(KIND_LABEL[k]) : k);
  const kindVerb = (k) => (KIND_VERB[k] ? T(KIND_VERB[k]) : k);

  const depLabel = (d) => `${String(d.rel).replace(/^(source|model|seed):/, "")}.${d.col}`;
  /* what happens inside a model before the column leaves it: alternatives of a UNION, or an inner calculation, each with the columns it reads */
  function innerHtml(inner) {
    if (!inner || !inner.length) return "";
    const used = (deps) => { const l = [...new Set(deps.map(depLabel))]; return l.length ? `<div class="br-uses"><span class="k">${T("reads")}</span> ${l.map((x) => chip(x, "src")).join("")}</div>` : `<div class="br-uses k">${T("reads no column")}</div>`; };
    return inner.map((c) => c.branches && c.branches.length > 1
      ? `<div class="jn-inner"><p class="k">${T("This step reads {col}, built inside the model from {n} alternative queries (UNION): each row comes from one of them.", { col: `<code>${esc(c.name)}</code>`, n: `<b>${c.branches.length}</b>` })}</p><ol class="branches">${c.branches.map((b) => `<li><pre class="jn-code">${oneLine(b.expr)}</pre>${used(b.deps || [])}</li>`).join("")}</ol></div>`
      : `<div class="jn-inner"><p class="k">${T("This step reads {col}, calculated inside the model as:", { col: `<code>${esc(c.name)}</code>` })}</p><pre class="jn-code">${oneLine(c.expr)}</pre></div>`).join("");
  }
  function stepLi(x, prevCol, showType) {
    const isSrc = x.nodeType === "source", m = isSrc ? null : result.modelMap.get(x.table);
    const cls = isSrc ? "lay-source" : layCls(m).trim();
    const layer = isSrc ? T("Source table") : m ? cap(m.layer) + (m.isFinal ? " " + T("(final)") : "") : "";
    const kind = x.kind || "direct";
    let what = "";
    if (x.nodeType === "model") {
      what = kind === "rename" ? `<span class="kbadge kind-rename">${T("Renamed")}</span> ${prevCol ? `<span class="k">${T("from")}</span> <code>${esc(prevCol)}</code> ` : ""}<span class="k">${T("to")}</span> <code>${esc(x.col)}</code>`
        : `<span class="kbadge kind-${esc(kind)}">${esc(kindVerb(kind))}</span>`;
      if (!PLAIN.test(kind) && x.expr) what += `<pre class="jn-code">${oneLine(x.expr)}</pre>`;
    }
    const col = m && m.columns.find((c) => c.name === x.col), desc = col && col.description && !/\{\{|\{%/.test(col.description) ? `<p class="jn-desc">${esc(col.description)}</p>` : "";
    const type = showType ? (x.type ? `<span class="st-type">${esc(x.type)}</span>` : `<span class="st-type na" title="${esc(T("Type not provided: no cast, no declared data_type, and not in catalog.json"))}">${T("type n/a")}</span>`) : "";
    return `<li class="jn ${cls}"><div class="jn-head"><span class="jn-tab">${esc(tableMode() ? x.tableName : x.table)}</span><b class="jn-col">${esc(x.col)}</b>${type}<span class="jn-layer">${esc(layer)}</span></div>${what ? `<div class="jn-what">${what}</div>` : ""}${innerHtml(x.inner)}${desc}</li>`;
  }
  function journeyOf(r) {
    const showType = r.steps.some((x) => x.type);
    return `<ol class="journey">${r.steps.map((x, k) => stepLi(x, k ? r.steps[k - 1].col : null, showType)).join("")}</ol>`;
  }
  /* all the source columns together, grouped by table, as the first point of the chain */
  function inputsLi(real, showType) {
    const by = new Map();
    real.forEach((r) => { const x = r.steps[0], t = tableMode() ? x.tableName : x.table; if (!by.has(t)) by.set(t, new Set()); by.get(t).add(x.col); });
    const n = real.length;
    return `<li class="jn lay-source"><div class="jn-head"><b class="jn-col">${n === 1 ? T("Source column") : T("{n} source columns", { n })}</b><span class="jn-layer">${by.size > 1 ? T("Source tables") : T("Source table")}</span></div><div class="jn-inputs">${[...by].map(([t, cols]) => `<div><span class="jn-tab">${esc(t)}</span> ${[...cols].map((c) => chip(c, "src")).join("")}</div>`).join("")}</div></li>`;
  }
  function chainHtml(real) {
    const showType = real.some((r) => r.steps.some((x) => x.type));
    const base = real[0].steps.slice(1), multi = new Set(real.map((r) => r.sourceTable + "." + r.sourceColumn)).size > 1;
    const first = real.length === 1 ? stepLi(real[0].steps[0], null, showType) : inputsLi(real, showType);
    return `<ol class="journey">${first}${base.map((x, k) => stepLi(x, k === 0 && multi ? null : real[0].steps[k].col, showType)).join("")}</ol>`;
  }

  function routesHtml(rows, col) {
    const first = rows[0], target = `${first.model}.${first.column}`;
    const real = rows.filter((r) => r.steps && r.steps.length);
    // the steps where the value is really computed (not just copied or renamed)
    const comps = [], seen = new Set();
    real.forEach((r) => r.steps.forEach((x, k) => {
      if (x.nodeType !== "model" || !x.kind || PLAIN.test(x.kind)) return;
      const key = [x.table, x.col, x.kind, x.expr].join("|"), dist = r.steps.length - 1 - k; // steps from the target column
      if (!seen.has(key)) { seen.add(key); comps.push(Object.assign({ dist }, x)); }
      else { const c = comps.find((y) => [y.table, y.col, y.kind, y.expr].join("|") === key); if (dist < c.dist) c.dist = dist; }
    }));
    comps.sort((a, b) => a.dist - b.dist); // the computation closest to the target first: it defines the column
    if (!real.length && first.transformations && !PLAIN.test(first.transformations)) comps.push({ dist: 0, table: first.model, tableName: first.model, col: first.column, kind: first.transformations, expr: first.expression });
    const head = `<h3>${T("Where {col} comes from", { col: `<code>${esc(target)}</code>` })}</h3>`;
    if (!real.length && col && col.missing && col.missing.length) return `${head}${brokenNote(col)}`;
    if (!comps.length && !real.length) return `${head}<div class="panel calc-none"><b>${T("No source column could be traced for {col}.", { col: `<code>${esc(target)}</code>` })}</b><p class="k" style="margin:6px 0 0">${first.expression ? T("Its definition is {expr}.", { expr: `<code>${oneLine(first.expression)}</code>` }) + " " : ""}${T("It may come from a table that is not in this project, an unresolved macro or a <code>select *</code> on an unknown table.")}</p></div>`;

    const lbl = (r) => `${tableMode() ? r.sourceTableName : r.sourceTable}.${r.sourceColumn}`;
    const srcs = [...new Set(real.filter((r) => r.sourceTable).map(lbl))];
    const crossed = new Set(); real.forEach((r) => r.steps.forEach((x) => { if (x.nodeType === "model" && x.table !== first.model) crossed.add(x.table); }));
    const renames = Math.max(0, ...real.map((r) => r.steps.filter((x, k) => k > 0 && x.kind === "rename").length));
    const via = crossed.size ? " " + T("after passing through {models}", { models: plural(crossed.size, "model") }) : "";
    const sig = (r) => r.steps.slice(1).map((x) => [x.table, x.col, x.kind, x.expr].join("|")).join(">");
    const shared = real.length > 0 && real.every((r) => sig(r) === sig(real[0]));
    const chainWords = (r) => r.steps.slice(1).map((x) => { const b = x.inner && x.inner.find((c) => c.branches && c.branches.length > 1); return `<b>${esc(tableMode() ? x.tableName : x.table)}</b> (${b ? T("a union of {n} queries", { n: b.branches.length }) : esc((x.kind === "rename" ? T("renamed") : !x.kind || x.kind === "direct" ? T("copied") : kindVerb(x.kind).toLowerCase()))})`; }).join(" → ");
    let lead;
    const colB = `<b>${esc(first.column)}</b>`;
    if (comps.length && !srcs.length) lead = T("{col} is generated in {model} ({kind}). It does not copy any source column.", { col: colB, model: `<b>${esc(comps[0].tableName || comps[0].table)}</b>`, kind: esc(kindLabel(comps[0].kind).toLowerCase()) });
    else if (comps.length) lead = T("{col} is computed in {model} ({kind}) from {srcs}{via}.", { col: colB, model: `<b>${esc(tableMode() ? comps[0].tableName : comps[0].table)}</b>`, kind: esc(kindLabel(comps[0].kind).toLowerCase()), srcs: plural(srcs.length, "source column"), via });
    else if (srcs.length === 1) lead = T("{col} is a copy of {src}{how}{via}. No calculation is applied.", { col: colB, src: `<code>${esc(srcs[0])}</code>`, how: renames ? T(", renamed {times}", { times: plural(renames, "time") }) : T(", with the same name"), via });
    else lead = T("{col} is a copy of {srcs} (no calculation is applied){via}.", { col: colB, srcs: plural(srcs.length, "source column"), via });

    if (shared && (comps.length || real[0].steps.length > 2)) lead = T("{col} starts from {srcs} and goes through {models}: {chain}.", { col: colB, srcs: plural(srcs.length, "source column"), models: plural(real[0].steps.length - 1, "model"), chain: chainWords(real[0]) });
    if (shared) return `${head}<p class="lead">${lead}</p><p class="k route-help">${T("Read from top to bottom. Each step says what the model does to the column, with the code.")}</p>${chainHtml(real)}`;
    let calc = "";
    if (comps.length) {
      const stepHtml = (x) => `<div class="calc-step"><div class="calc-top"><span class="kbadge kind-${esc(x.kind)}">${esc(kindLabel(x.kind))}</span><span class="k">${T("in {model}, column {col}", { model: `<b>${esc(tableMode() ? x.tableName : x.table)}</b>`, col: `<b>${esc(x.col)}</b>` })}</span></div>${x.expr ? `<pre class="calc-code">${oneLine(x.expr)}</pre>` : ""}</div>`;
      const earlier = comps.slice(1);
      const inputs = srcs.length ? `<div class="calc-in"><b>${T("Source columns it uses ({n})", { n: srcs.length })}</b><div>${srcs.slice(0, 12).map((l) => chip(l, "src")).join("")}${srcs.length > 12 ? `<span class="k">${T("+ {n} more", { n: srcs.length - 12 })}</span>` : ""}</div></div>` : "";
      calc = `<div class="panel calc"><b>${T("How it is calculated")}</b>${stepHtml(comps[0])}${inputs}</div>`;
    }
    const short = (r) => [...new Set(r.steps.slice(1).map((x) => (x.kind === "rename" ? T("renamed") : !x.kind || x.kind === "direct" ? T("copied") : kindVerb(x.kind).toLowerCase())))].join(", ");
    // the source columns are inputs of the calculation, they do not "become" the result: each journey stops at the input of the calculation
    const cmp = comps[0], isCmp = (x) => cmp && x.table === cmp.table && x.col === cmp.col;
    const upTo = (r) => { const i = r.steps.findIndex(isCmp); return i > 0 ? r.steps.slice(0, i) : r.steps; };
    const tails = [...new Set(real.map((r) => { const i = r.steps.findIndex(isCmp); return i >= 0 ? r.steps.slice(i + 1).map((x) => `<b>${esc(tableMode() ? x.tableName : x.table)}</b>`).join(" → ") : ""; }))].filter(Boolean);
    if (calc && tails.length === 1) calc = calc.replace(/<\/div>$/, `<p class="calc-tail k">${T("After the calculation, the column is passed on through {tail}.", { tail: tails[0] })}</p></div>`);
    const journeys = real.length ? `<h4 class="jn-title">${T("How each source column reaches the calculation ({n})", { n: real.length })}</h4><p class="k route-help">${T("A source column is one of the inputs of the calculation above, it does not become the result by itself. Open one to see how it is prepared before it is used.")}</p>
      ${real.map((r) => { const up = upTo(r), input = up[up.length - 1], pre = up.length - 1; return `<details class="jrn" ${real.length <= 3 ? "open" : ""}><summary>${chip(lbl(r), "src")}<span class="k">${pre ? T("is prepared as") : T("is read directly as")}</span> <b>${esc(input.col)}</b><span class="k">${T("in the calculation")}</span>${pre ? `<span class="k jrn-short">${plural(pre, "step")}: ${esc(short({ steps: up }))}</span>` : ""}</summary>${journeyOf({ steps: up })}</details>`; }).join("")}` : "";
    return `${head}<p class="lead">${lead}</p>${calc}${journeys}`;
  }
  function noColumns(m) { // why a model shows no column, and what to add to see them
    const ins = m.upstream.concat((m.upstreamSources || []).map(relShort));
    if (m.hasStar) return `<b>${T("The columns of {model} are not known.", { model: esc(m.name) })}</b> ${T("It is a <code>select *</code> on {inputs} whose columns are not declared. To list and trace them, add <code>target/catalog.json</code> (run <code>dbt docs generate</code>) to the project, or declare the columns in a YAML file.", { inputs: ins.length ? ins.map((x) => `<b>${esc(x)}</b>`).join(", ") : T("a table") })}`;
    return T("{model} has no column that could be read from its SQL or its YAML.", { model: `<b>${esc(m.name)}</b>` });
  }
  function column(v) {
    const real = result.models.filter((m) => m.kind !== "seed");
    const ordered = real.filter((m) => m.isFinal && m.kind === "model").concat(real.filter((m) => m.isFinal && m.kind !== "model"), real.filter((m) => !m.isFinal));
    const firstWithCols = ordered.find((x) => x.columns.length) || ordered[0]; // open on a model that has columns to trace
    if (!state.model || !result.modelMap.has(state.model) || result.modelMap.get(state.model).kind === "seed") state.model = firstWithCols && firstWithCols.name;
    const m = result.modelMap.get(state.model);
    if (!m) { v.innerHTML = `<div class="empty">${T("No model to trace.")}</div>`; return; }
    if (!state.column || !m.columns.some((c) => c.name === state.column)) state.column = m.columns[0] && m.columns[0].name;
    v.innerHTML = `<div class="toolbar"><label>${T("Model")} <select id="c-model">${ordered.map((x) => `<option value="${esc(x.name)}" ${x.name === m.name ? "selected" : ""}>${esc(x.name)}${x.isFinal ? " " + T("(final)") : ""}</option>`).join("")}</select></label>
      <label>${T("Column")} <select id="c-col">${m.columns.map((c) => `<option value="${esc(c.name)}" ${c.name === state.column ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
      <label>${T("Show")} <select id="c-view"><option value="names" ${state.lineageView !== "types" ? "selected" : ""}>${T("Column names")}</option><option value="types" ${state.lineageView === "types" ? "selected" : ""}>${T("Data types")}</option></select></label>
      <span class="k">${state.lineageView === "types" ? T("Each box is a column, labelled with its type. Yellow outline: the type changes at this step. Faded: type unknown (not declared, no cast, not in the catalog).") : T("Left: raw source columns. Right: the selected column. Dashed arrows: ambiguous (the column exists in several inputs).")}</span></div>
      <div id="c-summary"></div><div class="graphbox" id="c-box"></div><div id="c-paths"></div>`;
    $("#c-model").addEventListener("change", (e) => { state.model = e.target.value; state.column = null; render(); });
    $("#c-col").addEventListener("change", (e) => { state.column = e.target.value; render(); });
    $("#c-view").addEventListener("change", (e) => { state.lineageView = e.target.value; render(); });
    if (!state.column) { $("#c-box").innerHTML = `<div class="empty">${noColumns(m)}</div>`; return; }

    const t = result.trace(m.name, state.column);
    const col = m.columns.find((c) => c.name === state.column);
    const byId = new Map(t.nodes.map((n) => [n.id, n]));
    const typeView = state.lineageView === "types";
    const changed = (n) => { const pt = n.deps.map((d) => byId.get(d)).filter((x) => x && x.dataType); return !!(n.dataType && pt.length && pt.some((x) => x.dataType.toLowerCase() !== n.dataType.toLowerCase())); };
    const nodes = t.nodes.map((n) => {
      const base = (n.type === "source" ? "n-source" : n.type === "seed" ? "n-seed" : n.id === t.root ? "n-final" : "") + (n.type === "model" || n.type === "seed" ? layCls(result.modelMap.get(n.label)) : "");
      const extra = typeView ? (changed(n) ? " n-typechg" : n.dataType ? "" : " n-typeunk") : "";
      const sub = n.rows ? T("all rows (count)") : n.col;
      return { id: n.id, label: typeView ? (n.dataType || T("type unknown")) : nodeName(n), sub: typeView ? `${nodeName(n)}.${sub}` : sub + (n.dataType ? " · " + n.dataType : ""), layer: n.layer, cls: base + extra + (n.missing ? " n-broken" : ""), title: `${nodeName(n)}.${n.col}${n.dataType ? " : " + n.dataType : ""}${n.expr ? "\n" + n.expr : ""}` };
    });
    const colLeaves = t.leaves.filter((l) => !l.rows), rowLeaves = t.leaves.filter((l) => l.rows);
    const noneWhy = T(col.missing && col.missing.length ? "none: the column it reads was not found (see above)" : rowLeaves.length ? "none" : "none (constant or unresolved)");
    $("#c-summary").innerHTML = `<div class="panel" style="margin-bottom:12px"><b>${esc(m.name)}.${esc(state.column)}</b> ${kindSpan(col.kind)} ${col.dataType ? chip(col.dataType) : ""}<br>
      ${col.expr ? `<code>${esc(col.expr)}</code><br>` : ""}${brokenNote(col)}<span class="k">${T("Comes from {n} source column(s):", { n: colLeaves.length })}</span> ${colLeaves.map((l) => chip(`${nodeName(l)}.${l.col}${l.dataType ? " · " + l.dataType : ""}`, l.type === "source" ? "src" : "")).join("") || `<span class="k">${noneWhy}</span>`}
      ${rowLeaves.length ? `<br><span class="k">${T("Counts the rows of {tables}:", { tables: plural(rowLeaves.length, "source table") })}</span> ${rowLeaves.map((l) => chip(nodeName(l), l.type === "source" ? "src" : "")).join("")}` : ""}</div>`;
    G.render($("#c-box"), nodes, t.edges, { selected: t.root, width: 210 });

    const rows = P.lineageRows({ ...result, models: [m] }, false).filter((r) => r.column === state.column);
    $("#c-paths").innerHTML = rows.length ? routesHtml(rows, col) : "";
  }

  /* ------------------------------------------------- sources -> finals */
  function final(v) {
    const finals = result.models.filter((m) => m.isFinal && m.kind !== "seed");
    const rows = P.lineageRows(result, true);
    const q = (state.fsearch || "").toLowerCase(), fm = state.fmodel || "all";
    const filtered = rows.filter((r) => (fm === "all" || r.model === fm) && (!q || (r.model + " " + r.column + " " + r.sourceTable + " " + r.sourceColumn + " " + r.path).toLowerCase().includes(q)));
    v.innerHTML = `<p class="k">${T("For each column of the <b>final models</b> (models nothing else depends on): the raw source columns it is built from. Type a source column name in the search to run an <b>impact analysis</b> (which final columns would change).")}</p>
      <div class="toolbar"><select id="f-model"><option value="all">${T("All final models ({n})", { n: finals.length })}</option>${finals.map((m) => `<option value="${esc(m.name)}" ${m.name === fm ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>
      <input type="search" id="f-search" placeholder="${esc(T("Search model, column, source column…"))}" value="${esc(state.fsearch || "")}" style="min-width:300px" />
      <button class="btn ghost" id="f-csv" type="button">${T("Download CSV")}</button><span class="k">${T("{n} row(s)", { n: filtered.length })}</span></div>
      <div class="tablewrap"><table><thead><tr><th>${T("Final model")}</th><th>${T("Column")}</th><th>${T("Source column")}</th><th>${T("Path")}</th><th>${T("Transformations")}</th></tr></thead><tbody>
      ${filtered.slice(0, 1500).map((r) => `<tr><td>${modelChip(r.model)}</td><td><a class="chip" data-trace-model="${esc(r.model)}" data-trace-col="${esc(r.column)}">${esc(r.column)}</a></td><td>${r.sourceTable ? chip(`${tableMode() ? r.sourceTableName : r.sourceTable}.${r.sourceColumn}`, "src") : '<span class="k">-</span>'}</td><td><code>${esc(tableMode() ? r.tablePath : r.path)}</code></td><td>${esc(r.transformations)}</td></tr>`).join("")}
      </tbody></table></div>${filtered.length > 1500 ? `<p class="k">${T("Showing the first 1500 rows. Use the filters or download the CSV.")}</p>` : ""}`;
    $("#f-model").addEventListener("change", (e) => { state.fmodel = e.target.value; render(); });
    $("#f-search").addEventListener("input", (e) => { state.fsearch = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#f-search"); i.focus(); i.setSelectionRange(pos, pos); });
    $("#f-csv").addEventListener("click", () => download("column_lineage_final_models.csv", csv(X.LINEAGE_HEADERS, filtered)));
    v.querySelectorAll("[data-trace-model]").forEach((a) => a.addEventListener("click", () => go("column", { model: a.dataset.traceModel, column: a.dataset.traceCol })));
  }

  /* ------------------------------------------------------- relationships */
  function relations(v) {
    const q = (state.rsearch || "").toLowerCase();
    const rows = result.relationships.filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q));
    v.innerHTML = `<p class="k">${T("How models are linked: <b>joins</b> found in the SQL (with the columns on each side, resolved back to the models or sources they come from) and <b>relationships tests</b> declared in YAML.")}</p>
      <div class="toolbar"><input type="search" id="r-search" placeholder="${esc(T("Filter…"))}" value="${esc(state.rsearch || "")}" /><span class="k">${T("{n} relationship(s)", { n: rows.length })}</span></div>
      <div class="tablewrap"><table><thead><tr><th>${T("Model")}</th><th>${T("Kind")}</th><th>${T("Join type")}</th><th>${T("Joined with")}</th><th>${T("Left column(s)")}</th><th></th><th>${T("Right column(s)")}</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${modelChip(r.model)}</td><td>${r.kind === "test" ? T("yaml test") : T("SQL join")}</td><td>${esc(r.joinType)}</td><td>${esc(r.joinedTable)}</td><td>${r.left.map((x) => chip(x)).join("")}</td><td>=</td><td>${r.right.map((x) => chip(x)).join("")}</td></tr>`).join("")}</tbody></table></div>
      <h3>${T("Dependency list (ref / source)")}</h3><div class="tablewrap"><table><thead><tr><th>${T("Model")}</th><th>${T("Reads from models")}</th><th>${T("Reads from sources")}</th></tr></thead><tbody>
      ${result.models.map((m) => `<tr><td>${modelChip(m.name)}</td><td>${m.upstream.map(modelChip).join("") || '<span class="k">-</span>'}</td><td>${m.upstreamSources.map(sourceChip).join("") || '<span class="k">-</span>'}</td></tr>`).join("")}</tbody></table></div>`;
    $("#r-search").addEventListener("input", (e) => { state.rsearch = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#r-search"); i.focus(); i.setSelectionRange(pos, pos); });
  }


  /* -------------------------------------------------------------- impact */
  function impactTargets() {
    const srcs = result.sources.map((x) => ({ rel: x.id, label: `${x.source}.${x.table}`, group: "Source tables" }));
    const mods = result.models.map((m) => ({ rel: "model:" + m.name, label: m.name + (m.isFinal ? " (final)" : ""), group: m.kind === "seed" ? "Seeds" : "Models" }));
    return srcs.concat(mods);
  }
  function impactColumns(rel) {
    if (rel.startsWith("model:")) { const m = result.modelMap.get(rel.slice(6)); return m ? m.columns.map((c) => c.name) : []; }
    const s = result.sourceMap.get(rel); return s ? [...new Set(s.columns.map((c) => c.name).concat(s.usedColumns))].sort() : [];
  }
  function impactRows(res) {
    return res.models.map((m) => ({ model: m.name, distance: m.hops, final: m.isFinal ? T("yes") : "", path: m.path.join(" > "), exposures: m.exposures.join("; "), via: m.viaColumns ? T("column lineage") : T("reads the table"), columns: m.columns.map((c) => T("{col} (from {from})", { col: c.col, from: c.from })).join("; ") }))
      .concat(res.also.map((m) => ({ model: m.name, distance: m.hops, final: m.isFinal ? T("yes") : "", via: T("reads the table (column not traced: may be used in a filter or join)"), columns: "" })));
  }
  function finalsBlock(res, fin) {
    if (!fin.length) return `<p class="k">${state.lvl && state.lvl.down !== "all" ? T("No final model is reached at this level.") : T("No final model is reached.")}</p>`;
    const expo = (m) => m.exposures.map((n) => chip(n, "warn")).join("") || `<span class="k">${T("none declared")}</span>`;
    return `<h3>${T("Final models reached ({n})", { n: fin.length })}</h3><p class="k">${T("A final model has no model after it in this project. What may lie beyond it are exposures (dashboards, apps, extracts) when they are declared in the YAML or in the manifest.")}</p>
      <div class="tablewrap"><table><thead><tr><th>${T("Final model")}</th><th>${T("Steps")}</th><th>${T("Path from the change")}</th><th>${T("Final columns affected")}</th><th>${T("Exposures downstream")}</th></tr></thead><tbody>${fin.map((m) => `<tr><td>${modelChip(m.name)}</td><td>${m.hops}</td><td><code>${esc(m.path.join(" → "))}</code></td><td>${m.columns.map((c) => chip(c.col)).join("") || '<span class="k">-</span>'}</td><td>${expo(m)}</td></tr>`).join("")}</tbody></table></div>
      ${res.exposures.length ? `<p><b>${T("All exposures affected:")}</b> ${res.exposures.map((e) => chip(e.name + (e.type ? " · " + e.type : ""), "warn")).join("")}</p>` : ""}${offFinalExposures(res, fin)}`;
  }
  // an exposure can read a model that is not final: the counter includes it but the table of final models cannot show it
  function offFinalExposures(res, fin) {
    const finNames = new Set(fin.map((m) => m.name));
    const reached = new Set(res.models.map((m) => m.name)); if (res.target.startsWith("model:")) reached.add(res.target.slice(6));
    const off = res.exposures.filter((e) => !e.dependsOn.some((d) => finNames.has(d)));
    if (!off.length) return "";
    return off.map((e) => {
      const at = e.dependsOn.filter((d) => reached.has(d) || "source:" + d === res.target);
      return `<p class="k">${T(at.length > 1 ? "The exposure {exp} is attached to {at}, which are not final models, so it is not in the table above." : "The exposure {exp} is attached to {at}, which is not a final model, so it is not in the table above.", { exp: chip(e.name, "warn"), at: at.map((d) => (result.modelMap.has(d) ? modelChip(d) : chip(d, "src"))).join("") || T("another table") })}</p>`;
    }).join("");
  }
  function seedSourceNote(m) {
    const ids = m.feedsSources || [];
    if (!ids.length) return "";
    return `<br><span class="k">${T("Loads the table read by {src} (same table name), so the models that read this source are counted here.", { src: ids.map((id) => sourceChip(id)).join("") })}</span>`;
  }
  function upstreamBlock(res, head, total, tgt) {
    const link = (x) => (x.type === "source" ? chip(x.name, "src") : modelChip(x.name));
    return `${res.items.length ? `<div class="tablewrap"><table><thead><tr><th>${T("Upstream")}</th><th>${T("Type")}</th><th>${T("Steps")}</th><th>${T("Path to this model")}</th><th>${T("Columns involved")}</th></tr></thead><tbody>
        ${res.items.map((x, i) => `${head ? head(i, 5) : ""}<tr><td>${link(x)}</td><td>${esc(x.type)}${x.layer ? " · " + esc(x.layer) : ""}</td><td>${x.hops}</td><td><code>${esc(x.path.join(" → "))}</code></td><td>${x.columns.map((c) => chip(c)).join("") || '<span class="k">-</span>'}</td></tr>`).join("")}</tbody></table></div>` : `<p class="panel">${total ? T("No upstream item at this level.") : tgt && tgt.kind === "seed" ? T("Nothing upstream: this is a seed, loaded by <code>dbt seed</code> from the CSV file {file}.", { file: `<code>${esc(tgt.path)}</code>` }) : T("0 model and 0 source upstream: this model reads nothing.")}</p>`}`;
  }
  function impactTab(v) {
    const targets = impactTargets();
    if (!state.impactRel || !targets.some((t) => t.rel === state.impactRel)) {
      const firstUsed = result.sources.find((x) => x.usedBy.length);
      state.impactRel = firstUsed ? firstUsed.id : (targets[0] && targets[0].rel); state.impactCol = "";
    }
    const cols = impactColumns(state.impactRel);
    const res = P.impact(result, state.impactRel, state.impactCol);
    const isModel = state.impactRel.startsWith("model:");
    const tgtModel = isModel ? result.modelMap.get(state.impactRel.slice(6)) : null;
    const isFinalTarget = !!(tgtModel && tgtModel.isFinal && !res.models.length);
    const tgtExposures = isFinalTarget ? (result.exposures || []).filter((e) => e.dependsOn.includes(tgtModel.name)).map((e) => e.name) : [];
    const upRes = isModel ? P.upstream(result, state.impactRel, state.impactCol) : null;
    const lv = state.lvl || (state.lvl = { down: "all", up: "all" });
    const pass = (dir, x) => lv[dir] === "all" || x.hops === +lv[dir];
    const downItems = res.models.filter((x) => pass("down", x));
    const upItems = upRes ? upRes.items.filter((x) => pass("up", x)) : [];
    const levelBar = (dir, items) => {
      const counts = {}; items.forEach((x) => { counts[x.hops] = (counts[x.hops] || 0) + 1; });
      const keys = Object.keys(counts).map(Number).sort((a, b) => a - b);
      if (keys.length < 2) return ""; // a single level: nothing to filter
      const b = (k, label) => `<button type="button" class="chip lvl ${String(lv[dir]) === String(k) ? "on" : ""}" data-dir="${dir}" data-lvl="${k}">${label}</button>`;
      return `<div class="levelbar"><span class="k">${T("Level (steps from the change):")}</span> ${b("all", T("All ({n})", { n: items.length }))}${keys.map((k) => b(k, `${k} (${counts[k]})`)).join("")}</div>`;
    };
    const lvlHead = (items, i, cols, dir) => lv[dir] === "all" && new Set(items.map((y) => y.hops)).size > 1 && (i === 0 || items[i - 1].hops !== items[i].hops) ? `<tr class="lvlrow"><td colspan="${cols}">${T("Level {n}", { n: items[i].hops })} · ${items.filter((y) => y.hops === items[i].hops).length}</td></tr>` : "";
    const groups = ["Source tables", "Models", "Seeds"].map((g) => ({ g, items: targets.filter((t) => t.group === g) })).filter((x) => x.items.length);
    const card = (n, l) => `<div class="card"><b>${n}</b><span>${T(l)}</span></div>`;
    const colChips = (m) => m.columns.length ? m.columns.map((c) => chip(c.col, "", `title="${esc(T("from {x}", { x: c.from }))}"`)).join("") : '<span class="k">-</span>';
    v.innerHTML = `<p class="k">${T("If this changes (renamed, dropped, different values), what is affected downstream? Choose a source table or a model, and optionally one column.")}</p>
      <div class="toolbar"><label>${T("Change in")} <select id="i-target">${groups.map((x) => `<optgroup label="${esc(T(x.g))}">${x.items.map((t) => `<option value="${esc(t.rel)}" ${t.rel === state.impactRel ? "selected" : ""}>${esc(t.label)}</option>`).join("")}</optgroup>`).join("")}</select></label>
        <label>${T("Column")} <select id="i-col"><option value="">${T("All columns")}</option>${cols.map((c) => `<option value="${esc(c)}" ${c === state.impactCol ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <button class="btn ghost" id="i-csv" type="button">${T("Download CSV")}</button></div>
      <div class="cards">${upRes ? card(upRes.items.filter((x) => x.type !== "source").length, "models upstream") + card(upRes.items.filter((x) => x.type === "source").length, "source tables upstream") : ""}${card(res.models.length, state.impactCol ? "models downstream using this column" : "models downstream")}${card(res.finals.length, "final models affected")}${card(res.columnCount, "columns affected downstream")}${card(res.exposures.length, "exposures downstream")}</div>
      <h2>${T("Downstream ({n}): what is affected if it changes", { n: res.models.length })}</h2>
      ${isFinalTarget ? `<div class="panel final-note"><b>${T("Final model: nothing in this project is affected.")}</b><p>${T("No model comes after {model}, so changing it{col} does not break or change any other model.", { model: `<b>${esc(tgtModel.name)}</b>`, col: state.impactCol ? " " + T("(or its column {col})", { col: "<b>" + esc(state.impactCol) + "</b>" }) : "" })} ${tgtExposures.length ? T("Only what reads it outside the project can be affected, here the declared exposures:") : T("Only what reads it outside the project can be affected, and no exposure (dashboard, app, extract) is declared for it.")}</p>${tgtExposures.length ? `<p>${tgtExposures.map((n) => chip(n, "warn")).join("")}</p>` : ""}</div>` : ""}
      <div id="i-down"${isFinalTarget ? " hidden" : ""}>
      ${levelBar("down", res.models)}
      ${finalsBlock(res, downItems.filter((m) => m.isFinal))}
      ${downItems.length ? `<div class="tablewrap"><table><thead><tr><th>${T("Model")}</th><th>${T("Level")}</th><th>${T("Layer")}</th><th>${T("Affected columns")}</th></tr></thead><tbody>
        ${downItems.map((m, i) => `${lvlHead(downItems, i, 4, "down")}<tr><td>${modelChip(m.name)}${m.isFinal ? ` <span class="k">${T("final")}</span>` : ""}</td><td>${m.hops || "-"}</td><td>${esc(m.layer)}</td><td>${colChips(m)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="panel">${res.models.length ? T("No model at this level.") : T("0 model downstream.")}</p>`}
      ${res.also.length ? `<h3>${T("Also read this table ({n}), but this column was not found in their column lineage", { n: res.also.length })}</h3><p class="k">${T("The column may still matter there (used in a filter, join or window). Check these models manually.")}</p><p>${res.also.map((m) => modelChip(m.name)).join("")}</p>` : ""}
      <p class="k">${T("Column impact follows column lineage only: filters, joins and group-bys that use the column are not counted as lineage.")}</p></div>
      ${upRes ? `<h2>${T("Upstream ({n}): what it is built from", { n: upRes.items.length })}</h2>${levelBar("up", upRes.items)}${upstreamBlock(Object.assign({}, upRes, { items: upItems }), (i, cols) => lvlHead(upItems, i, cols, "up"), upRes.items.length, tgtModel)}` : ""}`;
    v.querySelectorAll("button.lvl").forEach((b) => b.addEventListener("click", () => { lv[b.dataset.dir] = b.dataset.lvl; render(); }));
    $("#i-target").addEventListener("change", (e) => { state.impactRel = e.target.value; state.impactCol = ""; state.lvl = null; render(); });
    $("#i-col").addEventListener("change", (e) => { state.impactCol = e.target.value; state.lvl = null; render(); });
    $("#i-csv").addEventListener("click", () => download(`impact_${state.impactRel.replace(/^\w+:/, "")}${state.impactCol ? "_" + state.impactCol : ""}.csv`, csv(["direction", "model", "steps", "type", "final", "path", "exposures", "via", "columns"], impactRows(res).map((r) => Object.assign({ direction: T("downstream"), type: T("model") }, r, { steps: r.distance })).concat(upRes ? upRes.items.map((x) => ({ direction: T("upstream"), model: x.name, steps: x.hops, type: T(x.type), final: "", path: x.path.join(" > "), exposures: "", via: "", columns: x.columns.join("; ") })) : []))));
  }

  /* ------------------------------------------------------------- compare */
  function compareTab(v) {
    const d = result.diff;
    const loader = VIEWER ? "" : `<div class="panel" style="margin:12px 0"><b>${d ? T("Replace the previous version") : T("Load the previous version")}</b>
      <p class="k" style="margin:6px 0">${T("Open the folder of the other version of the project (an older copy, another branch), or a <b>.zip</b> of it. The version loaded at the top is treated as the <b>new</b> one.")}</p>
      <span class="pick"><button type="button" class="btn primary" aria-haspopup="true" aria-expanded="false">${T("Choose previous version")}</button><span class="pick-menu" hidden><label for="base-folder">${T("Folder")}</label><label for="base-zip">${T(".zip file")}</label></span></span><input id="base-folder" type="file" webkitdirectory directory multiple hidden /><input id="base-zip" type="file" accept=".zip" hidden />
      <span id="cmp-progress" class="progress" role="status"></span></div>`;
    if (!d) { v.innerHTML = `<p class="k">${T("Compare two versions of a project: which models, columns and sources were added, removed or changed, which column lineages moved, and which changes could break something downstream.")}</p>${loader}`; wireBaseline(); return; }
    const s = d.summary, card = (n, l, one) => `<div class="card"><b>${n}</b><span>${one && typeof n === "number" ? Tn(n, one, l) : T(l)}</span></div>`;
    const cols = (m) => [
      m.columns.added.length ? `<div><span class="kind-direct">+</span> ${T("columns added:")} ${m.columns.added.map((c) => chip(c)).join("")}</div>` : "",
      m.columns.removed.length ? `<div><span class="kind-aggregation">−</span> ${T("columns removed:")} ${m.columns.removed.map((c) => chip(c, "warn")).join("")}</div>` : "",
      ...m.columns.types.map((t) => `<div>${T("type of {col}:", { col: `<b>${esc(t.col)}</b>` })} ${esc(t.before)} → ${esc(t.after)}</div>`),
      ...m.columns.lineage.map((l) => `<div>${T("lineage of {col}:", { col: `<b>${esc(l.col)}</b>` })} ${l.before.map((x) => chip(x, "src")).join("") || `<span class="k">${T("none")}</span>`} → ${l.broken ? `<span class="kind-broken">${T("broken lineage")}</span> <span class="k">(${esc(l.broken.map(DF.trBroken).join("; "))})</span>` : l.after.map((x) => chip(x, "src")).join("") || `<span class="k">${T("none")}</span>`}</div>`),
      ...m.columns.descriptions.map((l) => `<div>${T("description of {col} changed:", { col: `<b>${esc(l.col)}</b>` })} <span class="k">${esc(l.before || T("(none)"))}</span> → ${esc(l.after || T("(none)"))}</div>`),
      ...m.columns.expression.map((l) => `<div>${T("expression of {col} changed:", { col: `<b>${esc(l.col)}</b>` })} <code>${esc(l.before)}</code> → <code>${esc(l.after)}</code></div>`),
    ].join("");
    v.innerHTML = `${loader}
      <p><span class="k">${T("Previous")}</span> <b>${esc(DF.label(d.before, d))}</b>${d.before.generatedAt ? ` <span class="k">(${esc(new Date(d.before.generatedAt).toLocaleDateString(I.locale()))})</span>` : ""} → <span class="k">${T("New")}</span> <b>${esc(DF.label(d.after, d))}</b></p>
      ${s.same ? `<div class="panel">${T("No structural difference found between the two versions.")}</div>` : ""}
      <div class="cards">${card(s.modelsAdded, "models added", "model added")}${card(s.modelsRemoved, "models removed", "model removed")}${card(s.modelsChanged, "models changed", "model changed")}${card(s.columnsAdded + " / " + s.columnsRemoved, "columns added / removed")}${card(s.lineageChanged, "column lineages changed", "column lineage changed")}${s.lineageBroken ? card(s.lineageBroken, "column lineages broken", "column lineage broken") : ""}${s.descriptionsChanged ? card(s.descriptionsChanged, "descriptions changed", "description changed") : ""}${card(s.breaking, "possibly breaking")}${card(s.impacted, "downstream models to re-check", "downstream model to re-check")}${card(s.finalImpacted, "final models touched", "final model touched")}</div>
      <div class="toolbar"><button class="btn ghost" id="cmp-md" type="button">${T("Download Markdown")}</button><button class="btn ghost" id="cmp-csv" type="button">${T("Download CSV")}</button></div>
      ${d.breaking.length ? `<h3>${T("Possibly breaking ({n})", { n: d.breaking.length })}</h3><div class="warnbox"><table><thead><tr><th>${T("Change")}</th><th>${T("Where")}</th><th>${T("Still used by")}</th></tr></thead><tbody>${d.breaking.map((b) => `<tr><td>${esc(T(b.kind))}</td><td><b>${esc(b.model)}${b.column ? "." + esc(b.column) : ""}</b></td><td>${b.usedBy.map(modelChip).join("")}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${d.models.added.length ? `<h3>${T("Models added ({n})", { n: d.models.added.length })}</h3><p>${d.models.added.map((m) => modelChip(m.name)).join("")}</p>` : ""}
      ${d.models.removed.length ? `<h3>${T("Models removed ({n})", { n: d.models.removed.length })}</h3><p>${d.models.removed.map((m) => chip(m.name, "warn")).join("")}</p>` : ""}
      ${d.models.changed.length ? `<h3>${T("Models changed ({n})", { n: d.models.changed.length })}</h3>${d.models.changed.map((m) => `<details class="panel" style="margin-bottom:8px"><summary><b>${esc(m.name)}</b> <span class="k">${esc(m.layer)}${m.isFinal ? " · " + T("final") : ""} · ${m.changes.map((c) => esc(T(c.type))).concat(m.columns.added.length ? ["+" + m.columns.added.length + " " + T("col")] : [], m.columns.removed.length ? ["-" + m.columns.removed.length + " " + T("col")] : [], m.columns.lineage.length ? [m.columns.lineage.length + " " + T("lineage")] : [], m.columns.lineage.some((l) => l.broken) ? [T("broken lineage")] : [], m.columns.descriptions.length ? [m.columns.descriptions.length + " " + T("col description")] : []).join(", ")}</span></summary>
        ${m.changes.map((c) => `<div>${esc(T(c.type))}: ${esc(DF.trDetail(c))}</div>`).join("")}${cols(m)}${m.sql ? `<p><button class="btn ghost" type="button" data-diff="${esc(m.name)}" aria-expanded="false">${T("View details")}</button></p><div class="codediff-host" data-host="${esc(m.name)}" hidden></div>` : ""}</details>`).join("")}` : ""}
      ${d.sources.added.length || d.sources.removed.length || d.sources.changed.length ? `<h3>${T("Sources")}</h3><ul>${d.sources.added.map((x) => `<li>${T("added:")} ${chip(x.id, "src")}</li>`).join("")}${d.sources.removed.map((x) => `<li>${T("removed:")} ${chip(x.id, "warn")}${x.usedBy.length ? " " + T("still used by") + " " + x.usedBy.map(modelChip).join("") : ""}</li>`).join("")}${d.sources.changed.map((x) => `<li>${chip(x.id, "src")} ${T("columns")} +[${esc(x.added.join(", "))}] −[${esc(x.removed.join(", "))}]${x.note ? " · " + esc(DF.trNote(x.note)) : ""}</li>`).join("")}</ul>` : ""}
      ${d.impacted.length ? `<h3>${T("Downstream models to re-check ({n})", { n: d.impacted.length })}</h3><p class="k">${T("Not changed themselves, but they read from something that changed.")}</p><p>${d.impacted.map(modelChip).join("")}</p>` : ""}`;
    v.querySelectorAll("[data-diff]").forEach((b) => b.addEventListener("click", () => {
      const host = v.querySelector(`[data-host="${CSS.escape(b.dataset.diff)}"]`), open = host.hidden;
      if (open && !host.innerHTML) host.innerHTML = codeDiff(d.models.changed.find((m) => m.name === b.dataset.diff).sql);
      host.hidden = !open; b.textContent = open ? T("Hide details") : T("View details"); b.setAttribute("aria-expanded", open);
    }));
    $("#cmp-md").addEventListener("click", () => download(`${result.project.name}_changes.md`, DF.toMarkdown(d), "text/markdown;charset=utf-8"));
    $("#cmp-csv").addEventListener("click", () => download(`${result.project.name}_changes.csv`, csv(DF.CSV_HEADERS, DF.csvRows(d))));
    wireBaseline();
  }
  /* old code / new code side by side: removed lines in red, added lines in green, long unchanged parts folded */
  function codeDiff(sql) {
    const rows = DF.lineDiff(sql.before, sql.after), CTX = 3, show = rows.map((r) => r.t !== "eq");
    const near = rows.map((_, i) => { for (let k = Math.max(0, i - CTX); k <= Math.min(rows.length - 1, i + CTX); k++) if (show[k]) return true; return false; });
    const cell = (c, cls) => `<td class="ln">${c ? c.n : ""}</td><td class="cd ${c ? cls : "none"}">${c ? esc(c.s) || "&nbsp;" : ""}</td>`;
    let html = "", i = 0, add = 0, del = 0;
    while (i < rows.length) {
      if (!near[i]) { let j = i; while (j < rows.length && !near[j]) j++; html += `<tr class="fold"><td colspan="4">${Tn(j - i, "{n} unchanged line", "{n} unchanged lines")}</td></tr>`; i = j; continue; }
      const r = rows[i++];
      if (r.l && r.t !== "eq") del++; if (r.r && r.t !== "eq") add++;
      html += `<tr>${cell(r.l, r.t === "eq" ? "" : "del")}${cell(r.r, r.t === "eq" ? "" : "add")}</tr>`;
    }
    return `<div class="codediff"><div class="cd-head"><span><b class="d">−${del}</b> ${T("removed")} <b class="a">+${add}</b> ${T("added")}</span></div>
      <div class="cd-scroll"><table><colgroup><col class="c-ln"><col><col class="c-ln"><col></colgroup><thead><tr><th colspan="2">${T("Old code")}</th><th colspan="2">${T("New code")}</th></tr></thead><tbody>${html}</tbody></table></div></div>`;
  }
  function wireBaseline() {
    const f = $("#base-folder"), z = $("#base-zip");
    if (z) z.addEventListener("change", (e) => { const en = [...e.target.files].map((x) => ({ path: x.name, file: x })); e.target.value = ""; loadBaseline(en); });
    if (f) f.addEventListener("change", (e) => { const en = [...e.target.files].map((x) => ({ path: x.webkitRelativePath || x.name, file: x })); e.target.value = ""; loadBaseline(en); });
  }
  /* a folder of a dbt project, -> an analysis */
  // where a version was loaded from, to tell two versions with the same project name apart
  function entriesLabel(entries) { return !entries || !entries.length ? "" : entries.length === 1 && /\.(json|zip)$/i.test(entries[0].path) ? entries[0].path.split("/").pop() : entries[0].path.split("/")[0]; }
  async function analyzeEntries(entries, say) {
    say(T("Reading…"));
    const files = await readFiles(await expandZips(entries), true);
    const snap = files.find((f) => /\.json$/i.test(f.path) && !DBT_JSON.test(f.path));
    if (snap) {
      const data = JSON.parse(snap.text);
      if (!data.models || !data.project || !data.edges) throw new Error(T("this JSON file is not a snapshot made by this tool (Export tab → Snapshot)"));
      return Object.assign(P.rehydrate(data), { loadedFrom: entriesLabel(entries) });
    }
    if (!files.some((f) => /\.sql$/i.test(f.path) || DBT_JSON.test(f.path))) throw new Error(T("no dbt project found there (no .sql file or manifest.json)"));
    say(T("Analyzing…"));
    await new Promise((r) => setTimeout(r, 20));
    return Object.assign(P.analyze(files), { loadedFrom: entriesLabel(entries) });
  }
  async function loadBaseline(entries) {
    const say = (t) => { const p = $("#cmp-progress"); if (p) p.textContent = t; };
    try {
      const base = await analyzeEntries(entries, say);
      result.diff = DF.compare(base, result);
      state.tab = "compare"; buildTabs(); render();
    } catch (e) { console.error(e); say(T("Could not compare: ") + Tw(e.message)); }
  }

  /* ----------------------------------------------- start screen: choose what to do */
  const slots = { before: null, after: null };
  function setMode(m) { $("#choice").hidden = m !== "choice"; $("#mode-doc").hidden = m !== "doc"; $("#mode-cmp").hidden = m !== "cmp"; $("#welcome").hidden = false; }
  function showChoice() { paintRecent(); $("#app").hidden = true; document.body.classList.remove("in-app"); setMode("choice"); window.scrollTo(0, 0); }
  function setSlot(which, entries) {
    slots[which] = entries && entries.length ? entries : null;
    const names = entries && entries.length ? (entries.length === 1 && /\.(json|zip)$/i.test(entries[0].path) ? entries[0].path : `${entries[0].path.split("/")[0]} (${Tn(entries.length, "{n} file", "{n} files")})`) : T("Nothing chosen (you can also drop a folder or .zip here)");
    $("#name-" + which).textContent = names;
    $("#slot-" + which).classList.toggle("ready", !!slots[which]);
    $("#cmp-go").disabled = !(slots.before && slots.after);
  }
  async function startCompare() {
    const say = (t) => { $("#cmp-start-progress").textContent = t; };
    $("#cmp-go").disabled = true;
    try {
      say(T("Previous version…")); const before = await analyzeEntries(slots.before, say);
      say(T("New version…")); const after = await analyzeEntries(slots.after, say);
      after.diff = DF.compare(before, after);
      say(""); show(after); go("compare");
    } catch (e) { console.error(e); say(T("Could not compare: ") + Tw(e.message)); }
    $("#cmp-go").disabled = !(slots.before && slots.after);
  }

  function shareViewer() {
    const html = X.toViewerHtml(result, { includeSql: !state.noSql });
    download(`${result.project.name}_interactive_documentation.html`, html, "text/html;charset=utf-8");
  }

  /* ------------------------------------------------------ test generator */
  const tgData = () => tgCache || (tgCache = TG.suggest(result, { keys: state.tgKeys || new Map(), sources: !state.tgNoSrc }));
  function testsAlert() {
    const g = tgData(), s = g.summary;
    const n = g.proposals.filter((p) => p.group === "tests").length;
    if (!n && (g.keyless.length || g.sourcesKeyless.length) && (s.modelsWithoutTests.length || s.sourcesWithoutTests.length)) return `<div class="panel tg-alert" style="margin:12px 0"><div><b>${T("Tests to add.")}</b> <span class="k">${Tn(s.modelsWithoutTests.length, "{n} model has no test at all.", "{n} models have no test at all.")} ${T("The generator found no key to start from: choose the key of your models in the test generator.")}</span></div><button class="btn primary" id="ov-tests" type="button">${T("Generate tests")}</button></div>`;
    if (!n) return "";
    return `<div class="panel tg-alert" style="margin:12px 0"><div><b>${T("Tests to add.")}</b> <span class="k">${s.modelsWithoutTests.length ? Tn(s.modelsWithoutTests.length, "{n} model has no test at all.", "{n} models have no test at all.") + " " : ""}${T("{a} of {b} columns have no test.", { a: s.columnsWithoutTests, b: s.columns })} ${s.sourcesWithoutTests.length ? Tn(s.sourcesWithoutTests.length, "{n} source table has no test.", "{n} source tables have no test.") + " " : ""}${Tn(n, "The generator can propose {n} test.", "The generator can propose {n} tests.")}</span></div><button class="btn primary" id="ov-tests" type="button">${T("Generate tests")}</button></div>`;
  }
  const TEST_LABEL = (p) => p.test.replace(/^dbt_utils\./, "dbt_utils.");
  function argText(p) {
    const a = p.args || {};
    if (p.test === "relationships") return `→ ${esc(String(a.to).replace(/^ref\('(.*)'\)$/, "$1"))}.${esc(a.field)}`;
    if (p.test === "accepted_values") return a.values.map((v) => esc(p.args.quote === false ? String(v) : `'${v}'`)).join(", ");
    if (p.test.endsWith("accepted_range")) return `≥ ${esc(a.min_value)}`;
    if (p.test.endsWith("unique_combination_of_columns")) return esc(a.combination_of_columns.join(" + "));
    if (p.test === "contract") return Tn(a.columns.length, "data_type on {n} column", "data_type on {n} columns");
    if (p.test.endsWith("expect_column_values_to_be_of_type")) return esc(a.column_type);
    return "";
  }
  function yamlView(f) { // an existing file shows the added lines with 3 lines around them; the rest is folded
    const lines = f.lines ? f.lines : f.text.replace(/\n$/, "").split("\n").map((s) => ({ s, add: true }));
    const near = lines.map((x, i) => lines.slice(Math.max(0, i - 3), i + 4).some((y) => y.add || y.del));
    let out = "", hidden = 0;
    const flush = () => { if (hidden) out += `<span class="fold">${Tn(hidden, "… {n} unchanged line", "… {n} unchanged lines")}</span>`; hidden = 0; };
    lines.forEach((x, i) => { if (!near[i]) { hidden++; return; } flush(); out += `<span class="${x.del ? "del" : x.add ? "add" : ""}">${esc(x.s) || " "}</span>`; });
    flush();
    return `<pre class="tg-yaml">${out}</pre>`;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* not a secure page (file://) */ }
    const ta = document.createElement("textarea"); ta.value = text; ta.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(ta); ta.select();
    let done = false; try { done = document.execCommand("copy"); } catch (e) { done = false; } ta.remove(); return done;
  }
  /* how the column types are checked: the person chooses */
  /* the kinds of tests to generate: the person ticks the ones they want, a recommended set is ticked at first */
  const KINDS = [
    ["unique", "unique", "Each value appears once.", true, "keys"],
    ["not_null", "not_null", "Never empty.", true, "keys"],
    ["unique_combination_of_columns", "unique_combination_of_columns", "One row per combination of the GROUP BY columns.", true, "keys", "dbt_utils"],
    ["relationships", "relationships", "Every value exists in the model it points to.", true, "rels"],
    ["accepted_values", "accepted_values", "Only the values a CASE further down expects.", true, "values"],
    ["contract", "dbt contract", "data_type on every column and contract: enforced: true. dbt stops the build if a type changes.", true, "types"],
    ["expect_column_values_to_be_of_type", "Type tests", "One test per column: a failed test instead of a stopped build, one query per column.", false, "types", "dbt_expectations"],
  ];
  const KIND_GROUPS = [["keys", "Key integrity", "On the probable keys of each table and model."], ["types", "Types and schema", "On the columns of the final models."], ["rels", "Relationships", "Between tables and models."], ["values", "Values", "On columns with a known set of values."]]; // two by two: the long families side by side, then the short ones
  const kindOf = (p) => (p.test === "contract" ? "contract" : p.test.split(".").pop());
  const RECOMMENDED = () => new Set(KINDS.filter((k) => k[3]).map((k) => k[0]));
  function kindChoice(g) {
    const count = (k) => g.proposals.filter((p) => kindOf(p) === k).length;
    const missingPkg = (pk) => (pk === "dbt_utils" ? !g.hasUtils : pk === "dbt_expectations" ? !g.hasExpect : false);
    const why = g.typesUnknown.length ? `<div class="tg-k-note">${T("No contract for {list}: {reason}", { list: g.typesUnknown.map((x) => modelChip(x.model)).join(""), reason: g.typesUnknown.some((x) => x.notProduced) && g.typesUnknown.every((x) => x.notProduced) ? T("a column is declared in the YAML but not produced by the SQL, and a contract needs both to list the same columns.") : hasCatalog() ? T("the type of some columns is unknown (computed without a cast, or not in catalog.json).") : T("the real column types are needed. Run <code>dbt docs generate</code> and load the project with its <code>target/</code> folder (catalog.json).") })}</div>` : "";
    const row = ([k, label, text, rec, grp, pk]) => {
      const n = count(k), on = n > 0 && state.tgKinds.has(k);
      const name = k === label ? `<code>${esc(label)}</code>` : `<b>${esc(T(label))}</b>`;
      const tags = (k === "contract" ? `<span class="tg-tag rec">${T("recommended")}</span>` : "") + (pk ? `<span class="tg-tag ${missingPkg(pk) ? "miss" : ""}" title="${esc(missingPkg(pk) ? T("needs the {pkg} package", { pkg: pk }) : T("package {pkg} installed", { pkg: pk }))}">${esc(pk)}${missingPkg(pk) ? " · " + T("not installed") : ""}</span>` : "");
      return `<label class="tg-k ${on ? "on" : ""} ${n ? "" : "off"}"><input type="checkbox" data-tg-kind="${k}" ${on ? "checked" : ""} ${n ? "" : "disabled"}><span class="tg-k-main"><span class="tg-k-name">${name}${tags}</span><span class="tg-k-text">${T(text)}</span>${k === "contract" ? why : ""}</span><span class="tg-k-n" title="${esc(T("proposed tests"))}">${n}</span></label>`;
    };
    const groups = KIND_GROUPS.map(([id, title, sub]) => `<section class="tg-g"><header><h4>${T(title)}</h4><span>${T(sub)}</span></header>${KINDS.filter((k) => k[4] === id).map(row).join("")}</section>`).join("");
    const sel = KINDS.filter((k) => state.tgKinds.has(k[0]) && count(k[0])).length, avail = KINDS.filter((k) => count(k[0])).length;
    return `<div class="panel tg-types"><div class="tg-kinds-head"><div><h3>${T("Kinds of tests to generate")}</h3><p class="k">${T("Only the ticked kinds are listed below and written in the YAML. The contract and the type tests can be ticked together.")}</p></div>
      <div class="tg-seg" role="group"><span class="k">${T("{a} of {b} kinds", { a: sel, b: avail })}</span><button class="btn ghost" id="tg-k-rec" type="button">${T("Recommended")}</button><button class="btn ghost" id="tg-k-all" type="button">${T("Choose all")}</button><button class="btn ghost" id="tg-k-none" type="button">${T("Choose none")}</button></div></div>
      <div class="tg-groups">${groups}</div></div>`;
  }
  /* models where no key was found: the person can say which column is the key */
  /* the key of each table and model: the person checks it, corrects it, chooses several columns, or says there is none */
  const KEY_WHY = {
    existing: "existing test", chosen: "chosen by you", name: "named after it", id: "column id", downstream: "copied as is by a staging model",
    inherited: "kept from the table it reads", joined: "kept through joins on keys", unique_key: "incremental unique_key", surrogate: "generate_surrogate_key",
    grain: "GROUP BY", group: "GROUP BY", join: "joined on these columns together",
  };
  function keyChoice(g) {
    const picked = state.tgKeys || new Map(), open = state.tgKOpen || new Set();
    const info = g.keysInfo || [];
    if (!info.length) return "";
    const row = (x) => {
      const cur = picked.has(x.id) ? [].concat(picked.get(x.id)) : x.cols;
      const keyText = cur.length ? cur.map((c) => `<code>${esc(c)}</code>`).join(" + ") : `<span class="k">${x.chosen ? T("no key (your choice)") : T("no key found")}</span>`;
      const why = x.why ? `<span class="chip ${x.chosen ? "" : "tg-maybe"}">${T(KEY_WHY[x.why] || x.why)}</span>` : "";
      const boxes = x.columns.map((c) => `<label class="tg-kc"><input type="checkbox" data-tg-kcol="${esc(x.id)}" value="${esc(c)}" ${cur.includes(c) ? "checked" : ""}> <code>${esc(c)}</code></label>`).join("");
      return `<tr><td>${x.isSource ? chip(x.label, "src") : modelChip(x.label)}</td><td>${keyText} ${why}</td><td>
        <details class="tg-kedit" data-tg-kopen="${esc(x.id)}" ${open.has(x.id) ? "open" : ""}><summary>${cur.length ? T("Correct") : T("Choose")}</summary>
          <p class="k">${T("Tick one column, or several when the key is a combination of columns.")}</p><div class="tg-kcols">${boxes}</div>
          <p class="tg-kbtns"><button class="btn ghost" type="button" data-tg-knone="${esc(x.id)}">${T("No key")}</button>${x.chosen ? `<button class="btn ghost" type="button" data-tg-kauto="${esc(x.id)}">${T("Back to the detected key")}</button>` : ""}</p></details></td></tr>`;
    };
    const missing = info.filter((x) => !x.cols.length && !x.chosen), found = info.filter((x) => x.cols.length || x.chosen);
    const section = (list) => { const src = list.filter((x) => x.isSource), mod = list.filter((x) => !x.isSource); return (src.length ? `<tr class="lvlrow"><td colspan="3">${T("Source tables")}</td></tr>${src.map(row).join("")}` : "") + (mod.length ? `<tr class="lvlrow"><td colspan="3">${T("Models")}</td></tr>${mod.map(row).join("")}` : ""); };
    const table = (list) => `<div class="tablewrap tg-keys-list"><table><colgroup><col style="width:28%"><col style="width:30%"><col></colgroup><thead><tr><th>${T("Table or model")}</th><th>${T("Key")}</th><th></th></tr></thead><tbody>${section(list)}</tbody></table></div>`;
    return `<div class="panel tg-keys"><h3>${T("Keys of the tables and models")}</h3>
      <p class="k">${T("The tests start from the keys. The generator recognises a key from an existing <code>unique</code> test, the <code>unique_key</code> of an incremental model, <code>generate_surrogate_key</code>, a GROUP BY, a join, or a column named after the table or model (<code>site_id</code>, <code>id_site</code>, <code>cd_site</code>, <code>num_site</code>...). Correct a key when it is wrong, tick several columns when the key is a combination (<code>unique_combination_of_columns</code> from dbt_utils and <code>not_null</code> on each column), or say there is none.")}</p>
      ${missing.length ? `<h4>${T("No key found ({n})", { n: missing.length })}</h4>${table(missing)}` : ""}
      ${found.length ? `<details class="tg-kfound" ${state.tgKFoundOpen || !missing.length ? "open" : ""}><summary>${T("Keys found or chosen ({n}): check or correct them", { n: found.length })}</summary>${table(found)}</details>` : ""}</div>`;
  }
  function testsTab(v) {
    const g = tgData(), s = g.summary;
    if (!state.tgKinds) state.tgKinds = RECOMMENDED();
    const shown = g.proposals.filter((p) => state.tgKinds.has(kindOf(p)));
    const nTests = g.proposals.filter((p) => p.group === "tests").length;
    const head = `<p class="k">${T("The generator looks for the models and columns that have no test and proposes only the tests that can catch a real problem: <code>unique</code> and <code>not_null</code> on probable keys, <code>relationships</code> when a column points to the key of another model, and <code>accepted_values</code> when a CASE downstream only knows some values of a column. It proposes nothing on descriptive columns, nothing the SQL already guarantees and nothing an existing test already covers. Each test says why it is proposed, and you tick the kinds of tests you want, column types included. Your files are not changed: you download the YAML and review it.")} ${T("Source tables are tested too: their keys and the foreign keys between them, under <code>sources:</code>. A key a model only copies from its input is tested once, where it starts.")}</p>`;
    const nSrc = g.proposals.filter((p) => p.group === "tests" && p.isSource).length;
    const figures = `<div class="cards tg-figs" style="--cols:${s.sources ? 5 : 3}">
        ${s.sources ? `<div class="card"><b>${s.sourcesWithoutTests.length} / ${s.sources}</b><span>${T("source tables without any test")}</span></div>
        <div class="card"><b>${s.sourceColumnsWithoutTests} / ${s.sourceColumns}</b><span>${T("source columns without any test")}</span></div>` : ""}
        <div class="card"><b>${s.modelsWithoutTests.length} / ${s.models}</b><span>${T("models without any test")}</span></div>
        <div class="card"><b>${s.columnsWithoutTests} / ${s.columns}</b><span>${T("model columns without any test")}</span></div>
        <div class="card"><b>${nTests}</b><span>${s.sources ? T("tests the generator can propose: {a} on sources, {b} on models", { a: nSrc, b: nTests - nSrc }) : T("tests the generator can propose")}</span></div></div>`;
    const skipped = g.skipped.length ? `<p class="k">${T("Ephemeral models cannot be tested by dbt, so they are left out: {list}", { list: g.skipped.map((x) => modelChip(x.model)).join("") })}</p>` : "";
    if (!state.tgOn) {
      v.innerHTML = `${head}${figures}<p>${g.proposals.length ? `<button class="btn primary big" id="tg-go" type="button">${T("Generate tests")}</button>` : `<button class="btn big" id="tg-go" type="button">${T("Generate tests")}</button>`}</p>${skipped}`;
      $("#tg-go").addEventListener("click", () => { state.tgOn = true; render(); });
      return;
    }
    const catalogNote = g.typesUnknown.length && !hasCatalog() ? ` ${T("To also check the column types with a dbt contract, load the project with its <code>target/</code> folder: run <code>dbt docs generate</code> first so that it holds catalog.json.")}` : "";
    const keyPanel = keyChoice(g);
    const bindKeys = () => {
      const redo = () => { tgCache = null; const y = window.scrollY; render(); window.scrollTo(0, y); };
      const keysMap = () => (state.tgKeys || (state.tgKeys = new Map()));
      v.querySelectorAll("[data-tg-kopen]").forEach((d) => d.addEventListener("toggle", () => { const o = state.tgKOpen || (state.tgKOpen = new Set()); if (d.open) o.add(d.dataset.tgKopen); else o.delete(d.dataset.tgKopen); }));
      const kf = v.querySelector(".tg-kfound"); if (kf) kf.addEventListener("toggle", () => { state.tgKFoundOpen = kf.open; });
      v.querySelectorAll("[data-tg-kcol]").forEach((c) => c.addEventListener("change", () => {
        const id = c.dataset.tgKcol, cols = [...v.querySelectorAll("[data-tg-kcol]")].filter((x) => x.dataset.tgKcol === id && x.checked).map((x) => x.value);
        keysMap().set(id, cols); redo();
      }));
      v.querySelectorAll("[data-tg-knone]").forEach((b) => b.addEventListener("click", () => { keysMap().set(b.dataset.tgKnone, []); redo(); }));
      v.querySelectorAll("[data-tg-kauto]").forEach((b) => b.addEventListener("click", () => { keysMap().delete(b.dataset.tgKauto); redo(); }));
    };
    if (!g.proposals.length) {
      const none = g.keyless.length || g.sourcesKeyless.length
        ? `<div class="panel tg-none"><b>${T("Nothing to propose yet.")}</b> <span class="k">${T("The generator found no probable key in {a} source tables and {b} models, and the other tests (foreign keys, accepted values) start from the keys. Choose below the key of the tables and models that have one.", { a: g.sourcesKeyless.length, b: g.keyless.length })}${catalogNote}</span></div>`
        : `<div class="panel tg-none"><b>${T("Nothing to propose.")}</b> <span class="k">${T("Every model already has the tests the generator knows how to suggest: keys, foreign keys and the values a CASE expects are covered.")}${catalogNote}</span></div>`;
      v.innerHTML = `${head}${figures}${none}${keyPanel}${skipped}`;
      bindKeys();
      return;
    }
    if (!state.tgSel) state.tgSel = new Map();
    const isSel = (p) => (state.tgSel.has(p.id) ? state.tgSel.get(p.id) : p.selected);
    const chosen = shown.filter(isSel);
    const out = chosen.length ? TG.build(result, chosen) : { files: [], snippets: [], key: "" };
    const needsUtils = shown.some((p) => p.needs === "dbt_utils");
    const byModel = new Map(); shown.slice().sort((a, b) => (b.isSource ? 1 : 0) - (a.isSource ? 1 : 0)).forEach((p) => { const id = (p.isSource ? "source:" : "") + p.model; if (!byModel.has(id)) byModel.set(id, []); byModel.get(id).push(p); });
    let lastKind = null;
    const catHead = (isSrc) => {
      const list = shown.filter((p) => !!p.isSource === isSrc), on = list.filter(isSel).length, cat = isSrc ? "src" : "mod";
      return `<tr class="lvlrow tg-cat"><td colspan="4"><span class="tg-cat-row"><b>${isSrc ? T("Source tables") : T("Models")}</b><span class="k">${T("{a} of {b} tests ticked", { a: on, b: list.length })}</span><span style="flex:1"></span><button class="btn ghost" type="button" data-tg-cat="${cat}" data-tg-cat-on="1" ${on === list.length ? "disabled" : ""}>${isSrc ? T("Tick all the source tests") : T("Tick all the model tests")}</button>${isSrc ? `<button class="btn ghost" type="button" id="tg-nosrc">${T("Do not test the sources")}</button>` : `<button class="btn ghost" type="button" data-tg-cat="${cat}" data-tg-cat-on="0" ${on ? "" : "disabled"}>${T("Untick all the model tests")}</button>`}</span></td></tr>`;
    };
    const rows = [...byModel].map(([, ps]) => { const head2 = ps[0].isSource !== lastKind ? catHead(!!ps[0].isSource) : ""; lastKind = ps[0].isSource; return head2 + ps.map((p, i) => `<tr class="${i === 0 ? "tg-first" : ""}">
        <td>${i === 0 ? (p.isSource ? chip(p.model, "src") : modelChip(p.model)) : ""}</td>
        <td>${p.column ? `<code>${esc(p.column)}</code>` : `<span class="k">${T("whole model")}</span>`}</td>
        <td><label class="tg-pick"><input type="checkbox" data-tg="${esc(p.id)}" ${isSel(p) ? "checked" : ""}> <b>${esc(TEST_LABEL(p))}</b></label>${argText(p) ? `<div class="k">${argText(p)}</div>` : ""}</td>
        <td>${T(p.reason, Object.fromEntries(Object.entries(p.vars).map(([k, x]) => [k, `<code>${esc(x)}</code>`])))}${p.confidence === "medium" ? ` <span class="chip tg-maybe">${T("probable")}</span>` : ""}${p.needs && !(p.needs === "dbt_utils" ? g.hasUtils : g.hasExpect) ? ` <span class="chip warn">${T("needs the {pkg} package", { pkg: p.needs })}</span>` : ""}</td></tr>`).join(""); }).join("");
    const many = out.files.length > 1;
    const fileName = (f) => f.path.split("/").pop();
    v.innerHTML = `${head}${figures}
      ${kindChoice(g)}
      <div class="toolbar tg-bar"><b>${T("{a} of {b} tests chosen", { a: chosen.length, b: shown.length })}</b>
        <button class="btn" id="tg-all" type="button">${T("Tick every test")}</button><button class="btn" id="tg-none" type="button">${T("Untick every test")}</button>
        <span style="flex:1"></span>
        <button class="btn primary" id="tg-dl" type="button" ${out.files.length ? "" : "disabled"}>${many ? T("Download the YAML files (.zip)") : out.files.length ? T("Download {file}", { file: fileName(out.files[0]) }) : T("Download")}</button></div>
      ${needsUtils && !g.hasUtils ? `<p class="k">${T("Some tests come from the <code>dbt_utils</code> package, which this project does not install: they are not chosen by default. Add it to <code>packages.yml</code> and run <code>dbt deps</code> to use them.")}</p>` : ""}
      ${skipped}
      ${state.tgNoSrc && (result.sources || []).some((x) => x.declared) ? `<div class="panel tg-nosrc"><span><b>${T("The source tables are not tested.")}</b> <span class="k">${T("Their keys are tested on the models that read them instead, so nothing is lost.")}</span></span><button class="btn" id="tg-yessrc" type="button">${T("Test the sources again")}</button></div>` : ""}
      ${shown.length ? "" : `<div class="panel tg-none"><b>${T("No test to show.")}</b> <span class="k">${T("Tick at least one kind of test above that has proposals.")}</span></div>`}
      <div class="tablewrap" ${shown.length ? "" : "hidden"}><table class="tg-table"><thead><tr><th>${T("Table or model")}</th><th>${T("Column")}</th><th>${T("Test")}</th><th>${T("Why")}</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${keyPanel}
      ${out.files.length ? `<h3>${T("What you download")}</h3><p class="k">${T("Models that have no YAML entry yet go in a new file. For the models already described in a YAML file, the tests are added to that file, because dbt refuses a second entry for the same model: the lines already there stay as they are, the added lines are highlighted.")} ${T("The tests of a source table go under that table, in the file where the source is declared.")} ${T("Key used for the tests: <code>{key}</code> (the one your project uses, or the one of your dbt version).", { key: esc(out.key) })}</p>` : ""}
      ${out.files.map((f, i) => `<div class="panel tg-file"><div class="tg-file-head"><b>${esc(f.path)}</b> <span class="chip ${f.isNew ? "src" : ""}">${f.isNew ? T("new file") : T("existing file, lines added")}</span><span style="flex:1"></span><button class="btn ghost" data-tg-copy="${i}" type="button">${T("Copy")}</button></div>${yamlView(f)}</div>`).join("")}
      ${out.snippets.length ? `<h3>${T("To paste by hand")}</h3><p class="k">${T("These models are described in a YAML file this page could not rewrite safely (unusual layout, or a project opened from a saved copy). Paste the lines under the model in that file.")}</p>${out.snippets.map((x, i) => `<div class="panel tg-file"><div class="tg-file-head"><b>${esc(x.path)}</b> ${x.isSource ? chip(x.model, "src") : modelChip(x.model)}<span style="flex:1"></span><button class="btn ghost" data-tg-snip="${i}" type="button">${T("Copy")}</button></div><pre class="tg-yaml">${esc(x.text)}</pre></div>`).join("")}` : ""}`;
    bindKeys();
    v.querySelectorAll("[data-tg]").forEach((c) => c.addEventListener("change", () => { state.tgSel.set(c.dataset.tg, c.checked); const y = window.scrollY; render(); window.scrollTo(0, y); }));
    $("#tg-all").addEventListener("click", () => { shown.forEach((p) => state.tgSel.set(p.id, true)); render(); });
    const ns = $("#tg-nosrc"); if (ns) ns.addEventListener("click", () => { state.tgNoSrc = true; tgCache = null; keep(); });
    const ys = $("#tg-yessrc"); if (ys) ys.addEventListener("click", () => { state.tgNoSrc = false; tgCache = null; keep(); });
    v.querySelectorAll("[data-tg-cat]").forEach((b) => b.addEventListener("click", () => { const src = b.dataset.tgCat === "src", on = b.dataset.tgCatOn === "1"; shown.filter((p) => !!p.isSource === src).forEach((p) => state.tgSel.set(p.id, on)); keep(); }));
    $("#tg-none").addEventListener("click", () => { shown.forEach((p) => state.tgSel.set(p.id, false)); render(); });
    const keep = () => { const y = window.scrollY; render(); window.scrollTo(0, y); };
    v.querySelectorAll("[data-tg-kind]").forEach((c) => c.addEventListener("change", () => { if (c.checked) state.tgKinds.add(c.dataset.tgKind); else state.tgKinds.delete(c.dataset.tgKind); keep(); }));
    $("#tg-k-rec").addEventListener("click", () => { state.tgKinds = RECOMMENDED(); keep(); });
    $("#tg-k-all").addEventListener("click", () => { state.tgKinds = new Set(KINDS.map((k) => k[0])); keep(); });
    $("#tg-k-none").addEventListener("click", () => { state.tgKinds = new Set(); keep(); });
    $("#tg-dl").addEventListener("click", () => {
      if (!out.files.length) return;
      if (!many) download(fileName(out.files[0]), out.files[0].text, "text/yaml;charset=utf-8");
      else download(`${result.project.name}_generated_tests.zip`, X.zip(out.files.map((f) => ({ name: f.path, text: f.text }))), "application/zip");
    });
    const flash = async (b, text) => { const ok = await copyText(text); const old = b.dataset.label || (b.dataset.label = b.textContent); b.textContent = ok ? T("Copied") : T("Copy failed: select the code and press Ctrl+C"); clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = old; }, 2000); };
    v.querySelectorAll("[data-tg-copy]").forEach((b) => b.addEventListener("click", () => flash(b, out.files[+b.dataset.tgCopy].text)));
    v.querySelectorAll("[data-tg-snip]").forEach((b) => b.addEventListener("click", () => flash(b, out.snippets[+b.dataset.tgSnip].text)));
  }

  /* -------------------------------------------------------------- export */
  function exportTab(v) {
    const name = result.project.name;
    const canShare = window.DbtDocAssets && !VIEWER;
    const docs = [
      ...(canShare ? [["Interactive HTML (share this)", "One .html file with everything inside: graph, model details, column lineage, search. Your colleague just double-clicks it, nothing to install.", () => shareViewer()]] : []), // texts go through T() in card()
      ["Markdown documentation", "One .md file: statistics, sources, every model with its columns, relationships and column lineage.", () => download(`${name}_documentation.md`, X.toMarkdown(result), "text/markdown;charset=utf-8")],
      ["HTML report", "A standalone page you can send to colleagues or print to PDF.", () => download(`${name}_documentation.html`, X.toHtml(result), "text/html;charset=utf-8")],
    ];
    const data = [
      ["JSON (everything)", "All the data of this analysis, for your own scripts.", () => download(`${name}_documentation.json`, X.toJson(result), "application/json")],
    ];
    const card = (it, i, key) => `<div class="panel"><b>${T(it[0])}</b><p>${T(it[1])}</p><button class="btn primary" data-${key}="${i}" type="button">${T("Download")}</button></div>`;
    const sqlOpt = canShare ? `<p><label><input type="checkbox" id="opt-sql" ${state.noSql ? "" : "checked"}> ${T("Include the SQL code in the shared HTML (untick for a lighter, less revealing file)")}</label></p>` : "";
    v.innerHTML = `${sqlOpt}
      <p class="k">${T("Exports are written in the language chosen at the top of the page ({lang}).", { lang: I.lang() === "fr" ? "Français" : "English" })}</p>
      <h3 class="exp-h">${T("Documentation to read or share")}</h3><div class="exp">${docs.map((d, i) => card(d, i, "doc")).join("")}</div>
      <h3 class="exp-h">${T("Excel workbook (coloured, one sheet per table)")}</h3>
      <div class="exp"><div class="panel" style="grid-column:1/-1;display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:260px"><b>${esc(name)}.xlsx</b><p style="margin:4px 0 0">${T("One file, 7 sheets: <strong>Summary</strong> (key figures, clickable list of sheets, colour legend), <strong>Models</strong>, <strong>Columns</strong>, <strong>Sources</strong>, <strong>Relationships</strong>, <strong>Lineage (final models)</strong>, <strong>Lineage (all models)</strong>. Coloured headers, rows banded per model, colours by layer, materialization and transformation kind, frozen header, filters on every column.")}</p></div><button class="btn primary" id="xlsx-dl" type="button">${T("Download Excel")}</button></div></div>
      <h3 class="exp-h">${T("Data for later")}</h3><div class="exp">${data.map((d, i) => card(d, i, "dat")).join("")}</div>`;
    const cb = $("#opt-sql"); if (cb) cb.addEventListener("change", () => { state.noSql = !cb.checked; });
    v.querySelectorAll("[data-doc]").forEach((b) => b.addEventListener("click", () => docs[+b.dataset.doc][2]()));
    v.querySelectorAll("[data-dat]").forEach((b) => b.addEventListener("click", () => data[+b.dataset.dat][2]()));
    $("#xlsx-dl").addEventListener("click", () => download(`${name}_documentation.xlsx`, X.workbook(result, allRows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
  }


  /* ------------------------------------------------------- global search */
  const SR = window.DbtDoc.search;
  let sIndex = null, sFlat = [], sSel = 0;
  const gsIn = $("#gs-input"), gsPanel = $("#gs-panel"), gsList = $("#gs-list"), gsPrev = $("#gs-prev"), gsMode = $("#gs-mode");
  const hl = (text, q) => {
    const t = String(text || ""), rg = SR.ranges(t, q, gsMode.value);
    if (!rg.length) return esc(t);
    let out = "", at = 0;
    rg.forEach(([a, b]) => { if (a < at) return; out += esc(t.slice(at, a)) + "<mark>" + esc(t.slice(a, b)) + "</mark>"; at = b; });
    return out + esc(t.slice(at));
  };
  const TYPE_LABEL = { model: "Model", seed: "Seed", source: "Source", column: "Column", code: "Code", tag: "Tag" };
  function gsClose() { gsPanel.hidden = true; }
  function gsOpen(item) {
    if (!item) return;
    gsClose(); gsIn.blur();
    const reset = { search: "", folder: "all", tag: "all", layer: "all" };
    if (item.type === "model" || item.type === "seed" || item.type === "code") go("models", Object.assign({ model: item.model }, reset));
    else if (item.type === "tag") go("models", Object.assign({}, reset, { tag: item.name }));
    else if (item.type === "column" && !item.isSource) { const m = result.modelMap.get(item.model); if (m && m.kind !== "seed") go("column", { model: item.model, column: item.name }); else go("models", Object.assign({ model: item.model }, reset)); }
    else go("sources");
  }
  function gsPreview() {
    const it = sFlat[sSel], q = gsIn.value;
    if (!it) { gsPrev.innerHTML = ""; return; }
    const why = { name: "Matched in the name", alias: "Matched in the table name", tag: "Matched in the tag", description: "Matched in the description", code: "Matched in the code" }[it.field] || "Matched in the name";
    let body = "";
    if (it.type === "code") body = `<pre class="gs-code">${it.snippet.map((l, i) => { const n = it.snippetFrom + i; return `<span class="${n === it.hitLine ? "hit" : ""}"><i>${n}</i>${n === it.hitLine ? hl(l, q) : esc(l)}</span>`; }).join("\n")}</pre>`;
    else {
      const rows = [];
      if (it.where) rows.push(`<div><span class="k">${it.type === "column" ? T("In") : T("Where")}</span> ${esc(it.where)}</div>`);
      if (it.type === "column") { if (it.dataType) rows.push(`<div><span class="k">${T("Type")}</span> ${esc(it.dataType)}</div>`); if (it.kindCol) rows.push(`<div><span class="k">${T("Built as")}</span> ${kindSpan(it.kindCol)}</div>`); if (it.expr && it.expr !== it.name) rows.push(`<pre class="gs-expr">${esc(String(it.expr).replace(/\s+/g, " ").trim())}</pre>`); }
      if (it.tags && it.tags.length) rows.push(`<div>${it.tags.map((t) => chip(t)).join("")}</div>`);
      if (it.desc) rows.push(`<p class="gs-desc">${it.field === "description" ? hl(it.desc, q) : esc(it.desc)}</p>`);
      body = rows.join("");
    }
    gsPrev.innerHTML = `<div class="gs-ph"><span class="gs-ty ty-${it.type}">${T(TYPE_LABEL[it.type])}</span><b>${it.type === "code" ? esc(it.name) : hl(it.name, q)}</b></div><p class="k gs-why">${esc(T(why))}</p>${body}<p><button class="btn primary" type="button" id="gs-open">${T("Open")}</button></p>`;
    $("#gs-open").addEventListener("click", () => gsOpen(it));
  }
  function gsSelect(i, scroll) {
    sSel = i;
    gsList.querySelectorAll(".gs-item").forEach((b) => { const on = +b.dataset.i === i; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); if (on && scroll) b.scrollIntoView({ block: "nearest" }); });
    gsPreview();
  }
  function gsRender() {
    const q = gsIn.value;
    if (!q.trim()) { gsClose(); return; }
    if (!sIndex) sIndex = SR.build(result);
    const res = SR.run(sIndex, q, { mode: gsMode.value, limit: 30 });
    sFlat = res.groups.flatMap((g) => g.items); sSel = 0;
    let k = 0;
    const notes = [];
    if (!res.hasCode && q.trim().length >= 3) notes.push(T("The SQL code is not included in this file, so only names, columns, descriptions and tags are searched."));
    if (res.total > res.shown) notes.push(T("Showing the best {a} of {b}. Type more to narrow it down.", { a: res.shown, b: res.total }));
    gsList.innerHTML = res.groups.length
      ? res.groups.map((g) => `<div class="gs-group">${T(g.label)} <span class="k">${g.total}</span></div>${g.items.map((it) => `<button type="button" class="gs-item" role="option" data-i="${k++}"><span class="gs-ty ty-${it.type}">${T(TYPE_LABEL[it.type])}</span><span class="gs-name">${it.type === "code" ? esc(it.name) : hl(it.name, q)}</span><span class="gs-where">${esc(it.type === "code" ? it.where : it.where || "")}</span></button>`).join("")}`).join("") + notes.map((n) => `<p class="k gs-note">${esc(n)}</p>`).join("")
      : `<p class="gs-empty"><b>${T("No result for “{q}”.", { q: esc(q.trim()) })}</b><br><span class="k">${gsMode.value === "exact" ? T("Switch to Tolerant to accept missing letters, or type a shorter word.") : T("Try a shorter word or another spelling.")}</span></p>${notes.map((n) => `<p class="k gs-note">${esc(n)}</p>`).join("")}`;
    gsPanel.hidden = false;
    gsList.querySelectorAll(".gs-item").forEach((b) => { b.addEventListener("mouseenter", () => gsSelect(+b.dataset.i)); b.addEventListener("click", () => { gsSelect(+b.dataset.i); gsOpen(sFlat[+b.dataset.i]); }); });
    gsSelect(0);
  }
  gsIn.addEventListener("input", gsRender);
  gsIn.addEventListener("focus", () => { if (gsIn.value.trim()) gsRender(); });
  gsMode.addEventListener("change", gsRender);
  gsIn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && sFlat.length) { e.preventDefault(); gsSelect((sSel + 1) % sFlat.length, true); }
    else if (e.key === "ArrowUp" && sFlat.length) { e.preventDefault(); gsSelect((sSel - 1 + sFlat.length) % sFlat.length, true); }
    else if (e.key === "Enter") { e.preventDefault(); gsOpen(sFlat[sSel]); }
    else if (e.key === "Escape") { if (gsIn.value) gsIn.value = ""; gsClose(); gsIn.blur(); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#gsearch")) gsClose(); });
  document.addEventListener("keydown", (e) => {
    if (!document.body.classList.contains("in-app")) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || "")) || e.target.isContentEditable;
    if ((e.key === "/" && !typing) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) { e.preventDefault(); gsIn.focus(); gsIn.select(); }
  });

  /* -------------------------------------------------------------- wiring */
  /* one "choose project" button: a small menu offers a folder or a .zip, the rest is detected from the files */
  const closePicks = (except) => document.querySelectorAll(".pick").forEach((p) => { if (p === except) return; p.querySelector(".pick-menu").hidden = true; p.querySelector("button").setAttribute("aria-expanded", "false"); });
  document.addEventListener("click", (e) => {
    const pk = e.target.closest(".pick"), btn = pk && e.target.closest(".pick > button");
    closePicks(btn ? pk : null);
    if (btn) { const m = pk.querySelector(".pick-menu"); m.hidden = !m.hidden; btn.setAttribute("aria-expanded", String(!m.hidden)); }
    else if (pk) setTimeout(() => closePicks(), 0);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePicks();
    const l = e.target.closest && e.target.closest(".pick-menu label");
    if (l && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); l.click(); }
  });
  document.querySelectorAll(".pick-menu label").forEach((l) => l.setAttribute("tabindex", "0"));
  $("#name-mode").addEventListener("change", (e) => { state.nameMode = e.target.value; render(); });
  $("#tabs").addEventListener("click", (e) => { const b = e.target.closest(".tab"); if (b) go(b.dataset.tab); });
  $("#folder-input").addEventListener("change", (e) => {
    const files = [...e.target.files].map((f) => ({ path: f.webkitRelativePath || f.name, file: f }));
    if (!projectOpen()) setMode("doc"); // with a project open, the start screen stays hidden
    loadFromEntries(files);
    e.target.value = "";
  });
  $("#zip-input").addEventListener("change", (e) => {
    const files = [...e.target.files].map((f) => ({ path: f.name, file: f }));
    if (!projectOpen()) setMode("doc");
    loadFromEntries(files); e.target.value = "";
  });
  const dz = $("#dropzone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("over"); }));
  dz.addEventListener("drop", async (e) => {
    const items = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!items.length) return;
    loadNote(T("Reading folder…"));
    const acc = [];
    for (const it of items) await walkEntry(it, "", acc);
    if (!VIEWER && !$("#app").hidden && state.tab === "compare") loadBaseline(acc); // a folder dropped on the Compare tab is the previous version
    else loadFromEntries(acc);
  });
  $("#choose-doc").addEventListener("click", () => setMode("doc"));
  $("#choose-cmp").addEventListener("click", () => setMode("cmp"));
  document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => setMode("choice")));
  document.querySelectorAll("[data-home]").forEach((b) => b.addEventListener("click", () => { if (!VIEWER) showChoice(); }));
  ["before", "after"].forEach((w) => {
    const fromInput = (e) => { setSlot(w, [...e.target.files].map((f) => ({ path: f.webkitRelativePath || f.name, file: f }))); e.target.value = ""; };
    $("#in-" + w + "-folder").addEventListener("change", fromInput);
    $("#in-" + w + "-zip").addEventListener("change", fromInput);
    const z = $("#slot-" + w);
    ["dragenter", "dragover"].forEach((ev) => z.addEventListener(ev, (e) => { e.preventDefault(); z.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => z.addEventListener(ev, (e) => { e.preventDefault(); z.classList.remove("over"); }));
    z.addEventListener("drop", async (e) => {
      const items = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
      const acc = [];
      for (const it of items) await walkEntry(it, "", acc);
      setSlot(w, acc);
    });
  });
  $("#cmp-go").addEventListener("click", startCompare);
  const shareBtn = $("#btn-share");
  if (shareBtn) shareBtn.addEventListener("click", () => { go("export"); });
  const themeBtn = $("#btn-theme"), paintTheme = () => { themeBtn.textContent = document.documentElement.dataset.theme === "dark" ? T("Light mode") : T("Dark mode"); };
  paintTheme();
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next; paintTheme();
    try { localStorage.setItem("dbtdoc-theme", next); } catch (e) { /* private mode */ }
  });
  if (VIEWER) { // exported viewer: hide loading controls and open the embedded project
    document.querySelectorAll("[data-home]").forEach((b) => { b.style.cursor = "default"; b.title = ""; });
    const sl = $(".side-link"); if (sl) sl.hidden = true;
    [".top-actions .pick", "#btn-share"].forEach((q) => { const n = $(q); if (n) n.hidden = true; });
    const note = document.createElement("small"); note.className = "k"; note.id = "viewer-note";
    $(".top-actions").prepend(note); paintViewerNote();
    show(P.rehydrate(window.DbtDocData));
  }
  /* language: English by default, French on request; the choice is kept in this browser */
  function paintViewerNote() { const n = $("#viewer-note"); if (n) n.textContent = T("Read-only interactive documentation · generated {date}", { date: new Date(window.DbtDocData.meta.generatedAt).toLocaleString(I.locale()) }); }
  function paintLang() { document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === I.lang()))); }
  function switchLang(l) {
    if (l === I.lang()) return;
    I.setLang(l); I.applyStatic(document); paintLang(); paintTheme(); paintViewerNote();
    ["before", "after"].forEach((w) => { if (!slots[w]) setSlot(w, null); });
    if (result && !$("#app").hidden) { paintMeta(); buildTabs(); render(); }
    if (gsIn.value.trim() && !gsPanel.hidden) gsRender();
    paintRecent();
  }
  document.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => switchLang(b.dataset.lang)));
  I.applyStatic(document); paintLang(); paintTheme(); paintRecent();
  // allow dropping anywhere on the page when a project is already open
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => { if (!dz.contains(e.target) && !e.target.closest(".slot")) { e.preventDefault(); dz.dispatchEvent(new DragEvent("drop", { dataTransfer: e.dataTransfer })); } });
})();
