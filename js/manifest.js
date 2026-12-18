/* Reads dbt's target/manifest.json (and target/catalog.json when present).
   It gives the analysis what the plain SQL files cannot: compiled SQL (macros already resolved), real column types, columns of sources. */
(function (root) {
  "use strict";
  const lc = (s) => String(s || "").toLowerCase();
  const norm = (s) => lc(s).replace(/["`\[\]\s]/g, "");
  const ID = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
  const REL_RE = new RegExp('(?<![\\w$."`\\]])' + ID + "(?:\\s*\\.\\s*" + ID + "){1,2}(?![\\w$(])", "g");

  function colsFromCatalog(c) {
    if (!c || !c.columns) return [];
    return Object.keys(c.columns).map((k) => ({ name: lc(c.columns[k].name || k), dataType: lc(c.columns[k].type || ""), index: c.columns[k].index || 0 })).sort((a, b) => a.index - b.index);
  }
  function colsFromManifest(c) {
    return Object.keys(c || {}).map((k) => ({ name: lc(c[k].name || k), description: c[k].description || "", dataType: lc(c[k].data_type || ""), tests: [], meta: c[k].meta || {} }));
  }

  function create(manifest, catalog, wantedProject) {
    if (!manifest || typeof manifest !== "object" || !manifest.nodes) return null;
    const projectName = (manifest.metadata && manifest.metadata.project_name) || "";
    if (wantedProject && projectName && wantedProject !== projectName) return { mismatch: projectName };
    const nodes = manifest.nodes, srcs = manifest.sources || {};
    const cat = { nodes: (catalog && catalog.nodes) || {}, sources: (catalog && catalog.sources) || {} };
    const byUid = new Map();       // unique_id -> {kind, name}
    const map3 = new Map(), map2 = new Map();
    const mine = new Map();        // "kind:name" -> manifest node (this project)
    const tests = new Map();       // uid -> {model: [..], cols: {col: [..]}}
    const add = (uid, entry, db, schema, ident, relName) => {
      let parts = relName ? String(relName).split(".") : [db, schema, ident];
      parts = parts.filter(Boolean);
      if (parts.length >= 3) map3.set(norm(parts.slice(-3).join(".")), entry);
      if (parts.length >= 2) { const k = norm(parts.slice(-2).join(".")); if (!map2.has(k)) map2.set(k, entry); }
    };
    Object.keys(nodes).forEach((uid) => {
      const n = nodes[uid], t = n.resource_type;
      if (t === "model" || t === "seed" || t === "snapshot") {
        byUid.set(uid, { kind: t, name: n.name, ephemeral: t === "model" && n.config && n.config.materialized === "ephemeral" });
        if (!(n.config && n.config.materialized === "ephemeral")) add(uid, { t: "ref", name: n.name }, n.database, n.schema, n.alias || n.name, n.relation_name);
        if (!projectName || n.package_name === projectName) mine.set(t + ":" + n.name, { uid, n });
      } else if (t === "test") {
        const att = n.attached_node || (n.depends_on && n.depends_on.nodes && n.depends_on.nodes.find((x) => /^(model|seed|snapshot|source)\./.test(x)));
        if (!att) return;
        const tm = n.test_metadata || {};
        const entry = { name: tm.name || n.name, args: tm.kwargs || {} };
        if (!tests.has(att)) tests.set(att, { model: [], cols: {} });
        const rec = tests.get(att);
        if (n.column_name) (rec.cols[lc(n.column_name)] = rec.cols[lc(n.column_name)] || []).push(entry); else rec.model.push(entry);
      }
    });
    const sourceList = [];
    Object.keys(srcs).forEach((uid) => {
      const s = srcs[uid];
      const id = `source:${s.source_name}.${s.name}`;
      byUid.set(uid, { kind: "source", id });
      add(uid, { t: "source", s: s.source_name, tb: s.name }, s.database, s.schema, s.identifier || s.name, s.relation_name);
      if (!projectName || s.package_name === projectName) sourceList.push({ uid, id, s });
    });

    const api = {
      projectName, adapter: (manifest.metadata && manifest.metadata.adapter_type) || "", version: (manifest.metadata && manifest.metadata.dbt_version) || "", hasCatalog: !!catalog && (Object.keys(cat.nodes).length + Object.keys(cat.sources).length) > 0,
      nodeFor(name, kind) {
        const m = mine.get((kind === "snapshot" ? "snapshot" : "model") + ":" + name);
        if (!m) return null;
        const n = m.n, expected = new Set();
        let ephemeral = false;
        ((n.depends_on && n.depends_on.nodes) || []).forEach((u) => {
          const d = byUid.get(u); if (!d) return;
          if (d.ephemeral) ephemeral = true;
          expected.add(d.kind === "source" ? d.id : "model:" + d.name);
        });
        return { compiled: n.compiled_code || n.compiled_sql || "", expected, ephemeral, uid: m.uid };
      },
      convert(sql) {
        return String(sql).replace(REL_RE, (m) => {
          const parts = m.split(/\s*\.\s*/);
          let e = parts.length === 3 ? map3.get(norm(parts.join("."))) : null;
          if (!e) e = map2.get(norm(parts.slice(-2).join(".")));
          if (!e) return m;
          return e.t === "ref" ? `{{ ref('${e.name}') }}` : `{{ source('${e.s}', '${e.tb}') }}`;
        });
      },
      sources() {
        return sourceList.map(({ uid, id, s }) => ({
          id, source: s.source_name, table: s.name, identifier: s.identifier || s.name, description: s.description || "", sourceDescription: s.source_description || "",
          database: s.database || "", schema: s.schema || s.source_name, loader: s.loader || "", file: s.original_file_path || "",
          tags: [].concat(s.tags || []), loadedAtField: s.loaded_at_field || "",
          freshness: (() => { const f = s.freshness; if (!f) return null; const fm = (x) => (x && x.count ? `${x.count} ${x.period}` : ""); const w = fm(f.warn_after), e = fm(f.error_after); if (!w && !e) return null; /* dbt writes empty thresholds ({count: null}) for sources without freshness */ return { warnAfter: w, errorAfter: e, filter: f.filter || "" }; })(),
          columns: (() => { const c = colsFromCatalog(cat.sources[uid]); const m = colsFromManifest(s.columns); return c.length ? c.map((x) => Object.assign({ description: "", tests: [], meta: {} }, m.find((y) => y.name === x.name) || {}, { name: x.name, dataType: x.dataType })) : m; })(),
          tests: [],
        }));
      },
      catalogCols(kind, name) {
        const m = mine.get((kind === "snapshot" ? "snapshot" : kind === "seed" ? "seed" : "model") + ":" + name);
        return m ? colsFromCatalog(cat.nodes[m.uid]) : [];
      },
      ymlFor(name, kind) {
        const m = mine.get(kind + ":" + name); if (!m) return null;
        const n = m.n, t = tests.get(m.uid) || { model: [], cols: {} };
        const cols = colsFromManifest(n.columns);
        cols.forEach((c) => { c.tests = t.cols[c.name] || []; });
        Object.keys(t.cols).forEach((k) => { if (!cols.some((c) => c.name === k)) cols.push({ name: k, description: "", dataType: "", tests: t.cols[k], meta: {} }); });
        return { tags: [].concat(n.tags || []), name, description: n.description || "", columns: cols, tests: t.model, config: n.config || {}, file: n.patch_path ? String(n.patch_path).replace(/^[^:]*:\/\//, "") : "", meta: n.meta || {} };
      },
      /* only the manifest is available (no project files): rebuild the files the analyzer needs */
      synthFiles() {
        const files = [], dirs = { m: new Set(), s: new Set(), d: new Set() };
        mine.forEach(({ n, uid }, key) => {
          const kind = key.split(":")[0];
          const p = String(n.original_file_path || n.path || n.name + (kind === "seed" ? ".csv" : ".sql")).replace(/\\/g, "/");
          const top = p.split("/")[0];
          if (kind === "model") { dirs.m.add(top); files.push({ path: p, text: n.raw_code || n.raw_sql || "" }); }
          else if (kind === "snapshot") { dirs.s.add(top); files.push({ path: p, text: n.raw_code || n.raw_sql || "" }); }
          else { dirs.d.add(top); const cols = colsFromCatalog(cat.nodes[uid]).map((c) => c.name); const cm = colsFromManifest(n.columns).map((c) => c.name); files.push({ path: p, text: (cols.length ? cols : cm).join(",") + "\n" }); }
        });
        const list = (s, d) => "[" + (s.size ? [...s] : [d]).map((x) => `"${x}"`).join(", ") + "]";
        files.push({ path: "dbt_project.yml", text: `name: ${projectName || "dbt_project"}\nmodel-paths: ${list(dirs.m, "models")}\nsnapshot-paths: ${list(dirs.s, "snapshots")}\nseed-paths: ${list(dirs.d, "seeds")}\n` });
        return files;
      },
      relationFor(name, kind) {
        const m = mine.get((kind === "snapshot" ? "snapshot" : kind === "seed" ? "seed" : "model") + ":" + name); if (!m) return null;
        const n = m.n;
        return { tags: n.tags || [], alias: n.alias || "", relationName: n.relation_name || "", schema: n.schema || "", database: n.database || "" };
      },
      exposures() {
        const out = [];
        Object.keys(manifest.exposures || {}).forEach((uid) => {
          const e = manifest.exposures[uid];
          if (projectName && e.package_name && e.package_name !== projectName) return;
          const deps = ((e.depends_on && e.depends_on.nodes) || []).map((u) => { const d = byUid.get(u); return d ? (d.kind === "source" ? d.id.replace(/^source:/, "") : d.name) : ""; }).filter(Boolean);
          out.push({ name: e.name, type: e.type || "", owner: (e.owner && (e.owner.name || e.owner.email)) || "", description: e.description || "", dependsOn: deps });
        });
        return out;
      },
      catalogCounts() { return { nodes: Object.keys(cat.nodes).length, sources: Object.keys(cat.sources).length }; },
      counts() { return { models: [...mine.keys()].filter((k) => k.startsWith("model:")).length }; },
    };
    return api;
  }

  const api = { create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.manifest = api;
})(typeof window !== "undefined" ? window : globalThis);
