/* Reads a whole dbt project (list of {path, text}) and builds the documentation model:
   sources, models, DAG, statistics, column lineage (source -> final models) and join relationships. */
(function (root) {
  "use strict";
  const D = root.DbtDoc || {};
  // the analysis engines are only needed to analyze a folder; the exported viewer does not load them
  const need = (k) => root.DbtDoc[k] || (typeof require === "function" ? require("./" + k + ".js") : null);
  let yaml, sqlApi, lin, man;
  function engines() { yaml = yaml || need("yaml"); sqlApi = sqlApi || need("sql"); lin = lin || need("lineage"); man = man || need("manifest"); }
  void D;

  const lc = (s) => String(s).toLowerCase();
  // a column name from YAML or a seed header: plain names are not case sensitive; "Order ID" or quote: true keeps its spelling
  const PLAIN = /^[A-Za-z_][A-Za-z0-9_$]*$/;
  const yamlColName = (c) => { const v = String(c.name); return (c.quote === true || !PLAIN.test(v)) && !(PLAIN.test(v) && (v === v.toUpperCase() || v === v.toLowerCase())) ? v : v.toLowerCase(); };
  const IGNORED = /(^|\/)(target|dbt_packages|dbt_modules|node_modules|\.git|logs|venv|\.venv)\//;

  function dirname(p) { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); }
  function basename(p) { return p.slice(p.lastIndexOf("/") + 1); }
  function stem(p) { return basename(p).replace(/\.[^.]+$/, ""); }

  function normalizeTests(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach((t) => {
      if (typeof t === "string") out.push({ name: t, args: {} });
      else if (t && typeof t === "object") Object.keys(t).forEach((k) => out.push({ name: k, args: t[k] && typeof t[k] === "object" ? t[k] : {} }));
    });
    return out;
  }
  const toTags = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x).trim()).filter(Boolean);
  const fmtPeriod = (x) => (x && typeof x === "object" && x.count ? `${x.count} ${x.period || ""}`.trim() : "");
  function parseFreshness(src, tbl) { // table level overrides source level; `freshness: null` on the table switches it off
    const has = (o) => o && Object.prototype.hasOwnProperty.call(o, "freshness");
    const pick = (o) => (o && o.config && Object.prototype.hasOwnProperty.call(o.config, "freshness") ? o.config.freshness : has(o) ? o.freshness : undefined);
    let f = pick(tbl); const sf = pick(src);
    if (f === undefined) f = sf;
    else if (f && typeof f === "object" && sf && typeof sf === "object") f = Object.assign({}, sf, f); // dbt merges: what the table leaves out is inherited from the source
    const field = (tbl && (tbl.loaded_at_field || (tbl.config && tbl.config.loaded_at_field))) || (src && (src.loaded_at_field || (src.config && src.config.loaded_at_field))) || "";
    if (!f || typeof f !== "object") return null;
    const w = fmtPeriod(f.warn_after), e = fmtPeriod(f.error_after);
    if (!w && !e) return null;
    return { warnAfter: w, errorAfter: e, filter: f.filter || "", loadedAtField: field };
  }
  const refName = (s) => { const m = String(s || "").match(/ref\(\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/); return m ? (m[2] || m[1]) : null; };
  const srcName = (s) => { const m = String(s || "").match(/source\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/); return m ? { source: m[1], table: m[2] } : null; };

  const ADAPTER_DEFAULT = { snowflake: "merge", bigquery: "merge", databricks: "merge", redshift: "append", postgres: "append", duckdb: "append", spark: "append" };
  function analyze(inputFiles, options) {
    engines();
    options = options || {};
    const warnings = [];
    let files = inputFiles.map((f) => ({ path: f.path.replace(/\\/g, "/").replace(/^\.\//, ""), text: f.text }));
    const jsonIn = (name) => files.filter((f) => new RegExp("(^|/)(target/)?" + name + "\\.json$").test(f.path)).sort((a, b) => a.path.length - b.path.length)[0];
    const manFile = options.manifest ? null : jsonIn("manifest"), catFile = options.catalog ? null : jsonIn("catalog");
    let manifestObj = options.manifest || null, catalogObj = options.catalog || null;
    try { if (manFile) manifestObj = JSON.parse(manFile.text); } catch (e) { warnings.push("target/manifest.json could not be read (" + e.message + "); the SQL files are used instead."); }
    try { if (catFile) catalogObj = JSON.parse(catFile.text); } catch (e) { warnings.push("target/catalog.json could not be read; column types come from YAML only."); }
    const srcJsonFile = files.find((f) => /(^|\/)target\/sources\.json$/.test(f.path));
    let freshObj = null;
    try { if (srcJsonFile) freshObj = JSON.parse(srcJsonFile.text); } catch (e) { warnings.push("target/sources.json could not be read; source freshness results are not shown."); }
    files = files.filter((f) => !/(^|\/)(target\/)?(manifest|catalog)\.json$/.test(f.path) && !/(^|\/)target\/sources\.json$/.test(f.path));

    if (manifestObj && !files.some((f) => /\.sql$/i.test(f.path))) { // only the manifest was given
      const tmp = man.create(manifestObj, catalogObj, "");
      if (tmp && !tmp.mismatch) { files = files.concat(tmp.synthFiles()); warnings.push("Only target/manifest.json was provided: models were rebuilt from it (raw SQL, descriptions and tests as recorded by dbt)."); }
    }

    /* ---- project root */
    const rootCandidates = files.filter((f) => basename(f.path) === "dbt_project.yml" && !IGNORED.test(f.path)).sort((a, b) => a.path.length - b.path.length);
    let rootDir = rootCandidates.length ? dirname(rootCandidates[0].path) : "";
    if (rootCandidates.length > 1) warnings.push(`${rootCandidates.length} dbt projects were found in this folder; only "${rootDir || "."}" was analyzed. Load the other project folders separately: ${rootCandidates.slice(1).map((f) => dirname(f.path) || ".").join(", ")}`);
    if (!rootCandidates.length) {
      const first = files.length ? files[0].path.split("/")[0] : "";
      if (first && files.every((f) => f.path.startsWith(first + "/"))) rootDir = first;
      warnings.push("dbt_project.yml was not found: folder paths are guessed (models/, seeds/, snapshots/).");
    }
    files = files.filter((f) => (rootDir === "" || f.path.startsWith(rootDir + "/")) && !IGNORED.test(f.path.slice(rootDir.length)))
      .map((f) => ({ path: rootDir ? f.path.slice(rootDir.length + 1) : f.path, text: f.text }));

    let projectCfg = {};
    const projFile = files.find((f) => f.path === "dbt_project.yml");
    if (projFile) projectCfg = yaml.parse(projFile.text) || {};
    const projectName = projectCfg.name || (rootDir ? basename(rootDir) : "dbt_project");
    /* ---- packages installed by the project (packages.yml / dependencies.yml): the test generator needs to know about dbt_utils */
    const packages = [];
    files.filter((f) => /^(packages|dependencies)\.ya?ml$/.test(f.path)).forEach((f) => {
      const y = yaml.parse(f.text) || {};
      (Array.isArray(y.packages) ? y.packages : []).forEach((p) => { const n = p && (p.package || p.git || p.local || p.name); if (n) packages.push(String(n)); });
    });

    /* ---- {% docs name %} ... {% enddocs %} blocks (.md files): descriptions written as {{ doc("name") }} point to them */
    const docBlocks = new Map();
    files.filter((f) => /\.md$/i.test(f.path)).forEach((f) => {
      String(f.text).replace(/\{%-?\s*docs\s+([A-Za-z0-9_]+)\s*-?%\}([\s\S]*?)\{%-?\s*enddocs\s*-?%\}/g, (_, n, body) => { if (!docBlocks.has(n)) docBlocks.set(n, body.trim()); return _; });
    });
    const DOC_RE = /\{\{-?\s*doc\s*\(\s*(['"])([^'"]+)\1\s*(?:,\s*(['"])([^'"]+)\3\s*)?\)\s*-?\}\}/g;
    const unresolvedDocs = new Set();
    const resolveDocs = (text) => (typeof text === "string" && text.indexOf("doc") >= 0 ? text.replace(DOC_RE, (m, q, a, q2, b) => {
      const name = b || a; // doc('name') or doc('package', 'name')
      if (docBlocks.has(name)) return docBlocks.get(name);
      unresolvedDocs.add(name); return m;
    }) : text || "");
    let mf = manifestObj ? man.create(manifestObj, catalogObj, projectCfg.name || "") : null;
    if (mf && mf.mismatch) { warnings.push(`target/manifest.json belongs to another project ("${mf.mismatch}"); it was ignored.`); mf = null; }
    const mstat = { catalogNodes: mf ? mf.catalogCounts().nodes : 0, catalogSources: mf ? mf.catalogCounts().sources : 0, sourcesTyped: 0, sourcesTotal: 0, adapter: mf ? mf.adapter : "", manifest: !!mf, catalog: !!(mf && mf.hasCatalog), compiledModels: 0, rawModels: 0, version: mf ? mf.version : "" };
    const modelPaths = [].concat(projectCfg["model-paths"] || projectCfg["source-paths"] || ["models"]).map((p) => p.replace(/\/$/, ""));
    const seedPaths = [].concat(projectCfg["seed-paths"] || ["seeds"]).map((p) => p.replace(/\/$/, ""));
    const snapPaths = [].concat(projectCfg["snapshot-paths"] || ["snapshots"]).map((p) => p.replace(/\/$/, ""));
    const under = (p, dirs) => dirs.find((d) => p === d || p.startsWith(d + "/"));

    /* ---- project-level +materialized per folder */
    function configFor(relPath, key) {
      const tree = projectCfg.models && (projectCfg.models[projectName] || projectCfg.models);
      if (!tree || typeof tree !== "object") return null;
      const base = under(relPath, modelPaths);
      const segs = dirname(relPath).slice(base ? base.length : 0).split("/").filter(Boolean);
      let node = tree, val = tree["+" + key] || tree[key] || null;
      for (const s of segs) { node = node && node[s]; if (!node || typeof node !== "object") break; if (node["+" + key] || node[key]) val = node["+" + key] || node[key]; }
      return typeof val === "string" ? val : null;
    }

    function configValueFor(relPath, key) { // like configFor, for any value (enabled: false is a boolean)
      const tree = projectCfg.models && (projectCfg.models[projectName] || projectCfg.models);
      if (!tree || typeof tree !== "object") return undefined;
      const base = under(relPath, modelPaths);
      const segs = dirname(relPath).slice(base ? base.length : 0).split("/").filter(Boolean);
      const pick = (o) => (Object.prototype.hasOwnProperty.call(o, "+" + key) ? o["+" + key] : Object.prototype.hasOwnProperty.call(o, key) && typeof o[key] !== "object" ? o[key] : undefined);
      let node = tree, val = pick(tree);
      for (const sg of segs) { node = node && node[sg]; if (!node || typeof node !== "object") break; const v = pick(node); if (v !== undefined) val = v; }
      return val;
    }

    function tagsFor(relPath) { // +tags set in dbt_project.yml for the folders above the model (they add up)
      const tree = projectCfg.models && (projectCfg.models[projectName] || projectCfg.models);
      if (!tree || typeof tree !== "object") return [];
      const base = under(relPath, modelPaths);
      const segs = dirname(relPath).slice(base ? base.length : 0).split("/").filter(Boolean);
      let node = tree; const out = toTags(tree["+tags"] || tree.tags);
      for (const sg of segs) { node = node && node[sg]; if (!node || typeof node !== "object") break; out.push(...toTags(node["+tags"] || node.tags)); }
      return out;
    }

    /* ---- yaml schema files */
    const ymlModels = {}, ymlSeeds = {}, ymlSnaps = {};
    const sources = new Map();
    const exposures = [];
    const ymlTexts = new Map(), testKeys = { tests: 0, data_tests: 0 };
    files.filter((f) => /\.ya?ml$/.test(f.path) && !/(^|\/)(dbt_project|packages|profiles|selectors|dependencies)\.ya?ml$/.test(f.path)).forEach((f) => {
      const y = yaml.parse(f.text);
      if (!y || typeof y !== "object") { warnings.push(`YAML not readable: ${f.path}`); return; }
      if (Array.isArray(y.models) || Array.isArray(y.sources) || Array.isArray(y.seeds) || Array.isArray(y.snapshots)) ymlTexts.set(f.path, f.text); // kept for the test generator, which adds lines to these files
      if (/^\s*-?\s*data_tests\s*:/m.test(f.text)) testKeys.data_tests++;
      if (/^\s*-?\s*tests\s*:/m.test(f.text)) testKeys.tests++;
      const colsOf = (cols) => (Array.isArray(cols) ? cols : []).filter((c) => c && c.name).map((c) => ({
        name: yamlColName(c), description: resolveDocs(c.description), dataType: c.data_type || c.dataType || "",
        tests: normalizeTests(c.tests || c.data_tests), meta: c.meta || {},
      }));
      const entry = (m) => ({ tags: toTags(m.tags).concat(toTags(m.config && m.config.tags)), name: m.name, description: resolveDocs(m.description), columns: colsOf(m.columns), tests: normalizeTests(m.tests || m.data_tests), config: m.config || {}, file: f.path, meta: m.meta || {} });
      (Array.isArray(y.models) ? y.models : []).forEach((m) => { if (m && m.name) ymlModels[m.name] = entry(m); });
      (Array.isArray(y.seeds) ? y.seeds : []).forEach((m) => { if (m && m.name) ymlSeeds[m.name] = entry(m); });
      (Array.isArray(y.snapshots) ? y.snapshots : []).forEach((m) => { if (m && m.name) ymlSnaps[m.name] = entry(m); });
      (Array.isArray(y.sources) ? y.sources : []).forEach((s) => {
        if (!s || !s.name) return;
        (Array.isArray(s.tables) ? s.tables : []).forEach((t) => {
          if (!t || !t.name) return;
          const id = `source:${s.name}.${t.name}`;
          sources.set(id, {
            id, source: s.name, table: t.name, identifier: t.identifier || t.name, description: resolveDocs(t.description), sourceDescription: resolveDocs(s.description),
            database: s.database || s.catalog || "", schema: s.schema || s.name, loader: s.loader || "", file: f.path, declared: true,
            columns: colsOf(t.columns), tests: normalizeTests(t.tests || t.data_tests), usedBy: [], usedColumns: new Set(), tags: toTags(s.tags).concat(toTags(s.config && s.config.tags), toTags(t.tags), toTags(t.config && t.config.tags)),
            freshness: parseFreshness(s, t), loadedAtField: (parseFreshness(s, t) || {}).loadedAtField || t.loaded_at_field || s.loaded_at_field || "",
          });
        });
      });
      (Array.isArray(y.exposures) ? y.exposures : []).forEach((e) => { if (e && e.name) exposures.push({ name: e.name, type: e.type || "", owner: e.owner && (e.owner.name || e.owner.email) || "", description: resolveDocs(e.description), dependsOn: [].concat(e.depends_on || []).map((x) => refName(x) || (srcName(x) && `${srcName(x).source}.${srcName(x).table}`)).filter(Boolean) }); });
    });

    if (mf) mf.sources().forEach((ms) => { // sources known to dbt but not (or only partly) declared in the YAML files
      const cur = sources.get(ms.id);
      if (!cur) sources.set(ms.id, Object.assign({ declared: true, usedBy: [], usedColumns: new Set() }, ms));
      else { if (!cur.freshness && ms.freshness) cur.freshness = Object.assign({ loadedAtField: ms.loadedAtField }, ms.freshness); cur.tags = [...new Set(cur.tags.concat(ms.tags))]; if (!cur.loadedAtField) cur.loadedAtField = ms.loadedAtField; }
      if (!cur) { /* new entry above */ }
      else if (!cur.columns.length) cur.columns = ms.columns;
      else ms.columns.forEach((c) => { const x = cur.columns.find((y) => y.name === c.name); if (x && !x.dataType) x.dataType = c.dataType; });
    });

    if (mf) mf.exposures().forEach((e) => { if (!exposures.some((x) => x.name === e.name)) exposures.push(e); });

    /* ---- nodes */
    const srcByLower = new Map(); sources.forEach((x) => srcByLower.set(lc(x.source) + "." + lc(x.table), x));
    const canonSrc = (a, b) => { const x = srcByLower.get(lc(a) + "." + lc(b)); return x ? [x.source, x.table] : [a, b]; }; // source('RAW','T') == source('raw','t') for matching purposes
    const nodes = new Map(); // name -> node
    const addNode = (n) => { if (nodes.has(n.name)) warnings.push(`Duplicate model name ${n.name} (${nodes.get(n.name).path} and ${n.path}); the first one is kept.`); else nodes.set(n.name, n); };

    files.filter((f) => f.path.endsWith(".sql")).forEach((f) => {
      const mp = under(f.path, modelPaths), sp = under(f.path, snapPaths);
      if (!mp && !sp) return;
      let parsed = sqlApi.parse(f.text, canonSrc);
      const kind = sp && !mp ? "snapshot" : "model";
      const name = kind === "snapshot" && parsed.info.snapshot ? parsed.info.snapshot : stem(f.path);
      let compiled = false;
      const mn = mf && mf.nodeFor(name, kind);
      if (mn && mn.compiled && !mn.ephemeral) { // dbt already resolved the macros: read that SQL, if it matches what dbt says the model depends on
        const p2 = sqlApi.parse(mf.convert(mn.compiled), canonSrc);
        const got = new Set(p2.info.refs.map((r) => "model:" + r).concat(p2.info.sources.map((x) => `source:${x.source}.${x.table}`)));
        if (!p2.error && got.size === mn.expected.size && [...got].every((x) => mn.expected.has(x))) { p2.info.config = parsed.info.config; p2.info.snapshot = parsed.info.snapshot; parsed = p2; compiled = true; }
      }
      if (mf && mn) { if (compiled) mstat.compiledModels++; else mstat.rawModels++; } else if (mf) mstat.rawModels++;
      const rel = f.path.slice((mp || sp).length + 1);
      addNode({ name, kind, compiled, compiledSql: (mn && mn.compiled) || "", path: f.path, folder: dirname(rel), sql: f.text, parsed, config: parsed.info.config || {}, columns: [], warnings: [], joins: [], starBases: [] });
    });
    files.filter((f) => f.path.endsWith(".csv") && under(f.path, seedPaths)).forEach((f) => {
      const header = f.text.split(/\r?\n/)[0] || "";
      const cols = header.split(",").map((c) => yamlColName({ name: c.trim().replace(/^["']|["']$/g, "") })).filter(Boolean);
      addNode({ name: stem(f.path), kind: "seed", path: f.path, folder: dirname(f.path.slice(under(f.path, seedPaths).length + 1)), sql: "", parsed: null, config: {}, columns: cols.map((c) => ({ name: c, deps: [], kind: "seed", expr: "", origin: "csv" })), warnings: [], joins: [], starBases: [] });
    });

    /* ---- merge yml onto nodes */
    nodes.forEach((n) => {
      const y = (n.kind === "seed" ? ymlSeeds : n.kind === "snapshot" ? ymlSnaps : ymlModels)[n.name] || ymlModels[n.name];
      n.yml = y || (mf && mf.ymlFor(n.name, n.kind)) || null;
      if (y && mf) { const my = mf.ymlFor(n.name, n.kind); if (my && !y.columns.length) y.columns = my.columns; }
      n.description = n.yml ? n.yml.description : "";
      n.tests = n.yml ? n.yml.tests : [];
      n.configAll = Object.assign({}, n.yml ? n.yml.config : {}, n.config);
      n.materialization = n.kind === "seed" ? "seed" : n.kind === "snapshot" ? "snapshot" : (n.config.materialized || (mf && (mf.ymlFor(n.name, n.kind) || { config: {} }).config.materialized) || (n.yml && n.yml.config && n.yml.config.materialized) || configFor(n.path, "materialized") || "view");
      if (n.materialization === "incremental") {
        const mfc = mf ? (mf.ymlFor(n.name, n.kind) || { config: {} }).config : {};
        const pick = (k) => n.config[k] || mfc[k] || (n.yml && n.yml.config && n.yml.config[k]) || configFor(n.path, k) || "";
        const uk = pick("unique_key");
        n.incremental = { strategy: lc(pick("incremental_strategy")), uniqueKey: Array.isArray(uk) ? uk.join(", ") : String(uk || ""), onSchemaChange: String(pick("on_schema_change") || "") };
      }
      { // alias: the table in the warehouse may not be named like the model
        const mr = mf ? mf.relationFor(n.name, n.kind) : null;
        const pick = (k) => n.config[k] || (n.yml && n.yml.config && n.yml.config[k]) || configFor(n.path, k) || "";
        n.tableName = String(n.config.alias || (n.yml && n.yml.config && n.yml.config.alias) || (mr && mr.alias) || configFor(n.path, "alias") || n.name);
        n.aliased = lc(n.tableName) !== lc(n.name);
        n.relationName = (mr && mr.relationName) || "";
        n.dbSchema = String((mr && mr.schema) || pick("schema") || ""); n.dbName = String((mr && mr.database) || pick("database") || "");
      }
      n.tagList = [...new Set([].concat(toTags(n.config.tags), n.yml ? toTags(n.yml.tags) : [], tagsFor(n.path)))].sort();
      const lay = n.folder.split("/")[0];
      n.layer = lay || (/^stg_/.test(n.name) ? "staging" : /^int_/.test(n.name) ? "intermediate" : /^(fct|dim|fact|mart)_/.test(n.name) ? "marts" : "models");
      if (n.kind === "seed") n.layer = "seeds"; if (n.kind === "snapshot") n.layer = "snapshots";
    });
    /* ---- models switched off with enabled=false (in the SQL config, the YAML or dbt_project.yml): dbt does not build them */
    const disabled = [];
    nodes.forEach((n) => {
      if (n.kind === "seed") return;
      const sqlEn = n.config.enabled, ymlEn = n.yml && n.yml.config ? n.yml.config.enabled : undefined;
      const en = sqlEn !== undefined ? sqlEn : ymlEn !== undefined && ymlEn !== null ? ymlEn : configValueFor(n.path, "enabled");
      if (en === false || en === "false" || en === "False") disabled.push(n.name);
    });
    disabled.forEach((name) => nodes.delete(name));
    if (mf) { // count what was really read, once the switched-off models are left out
      const built = [...nodes.values()].filter((n) => n.kind !== "seed");
      mstat.compiledModels = built.filter((n) => n.compiled).length; mstat.rawModels = built.length - mstat.compiledModels;
    }
    if (disabled.length) warnings.push(`${disabled.length} model(s) are switched off with enabled=false and were left out, as dbt does: ${disabled.join(", ")}.`);
    Object.keys(ymlModels).forEach((k) => { if (!nodes.has(k) && !disabled.includes(k)) warnings.push(`Model ${k} is described in ${ymlModels[k].file} but no SQL file was found.`); });

    /* ---- edges + topological order */
    const refsOf = (n) => (n.parsed ? n.parsed.info.refs : []);
    const state = new Map(); const order = [];
    const visit = (n) => {
      if (state.get(n.name) === 2) return;
      if (state.get(n.name) === 1) { warnings.push(`Circular reference around ${n.name}`); return; }
      state.set(n.name, 1);
      refsOf(n).forEach((r) => { const m = nodes.get(r); if (m) visit(m); });
      state.set(n.name, 2); order.push(n);
    };
    nodes.forEach(visit);

    /* ---- lineage */
    const inferred = new Map(); // relId -> Set(col)
    const note = (rel, col) => { if (!inferred.has(rel)) inferred.set(rel, new Set()); inferred.get(rel).add(col); };
    const analyzed = new Map();
    const ctx = {
      noteColumn: note,
      columnsOf(rel) {
        if (rel.startsWith("model:")) {
          const n = nodes.get(rel.slice(6));
          if (!n) return null;
          if (n.kind === "seed") return { cols: new Set(n.columns.map((c) => c.name)), starBases: [] };
          const a = analyzed.get(n.name);
          if (!a) return null;
          if (n.parsed && n.parsed.error) { // SQL not readable: trust the YAML columns, and treat the model as open
            const y = (n.yml && n.yml.columns.length ? n.yml.columns : mf ? mf.catalogCols(n.kind, n.name) : []).map((c) => c.name);
            return y.length ? { cols: new Set(y), starBases: [], partial: true } : null;
          }
          return { cols: new Set(a.columns.map((c) => c.name)), starBases: a.starBases };
        }
        if (rel.startsWith("source:")) {
          const s = sources.get(rel);
          return s && s.columns.length ? { cols: new Set(s.columns.map((c) => c.name)), starBases: [], partial: true } : null;
        }
        return null;
      },
    };
    order.forEach((n) => {
      if (n.kind === "seed") { analyzed.set(n.name, { columns: n.columns, starBases: [] }); return; }
      const a = lin.analyzeModel(n.parsed, ctx);
      analyzed.set(n.name, a);
      n.columns = a.columns.map((c) => ({ name: c.name, deps: c.deps, kind: c.kind, expr: c.expr, dataType: c.dataType || "", origin: "sql", dynamic: !!c.dynamic, inner: c.inner, branches: c.branches, missing: c.missing }));
      n.starBases = a.starBases;
      n.joins = a.joins;
      n.warnings = n.parsed.warnings.concat(a.warnings);
    });

    /* downstream-first: columns that were only reached through SELECT * */
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      if (n.kind === "seed") continue;
      const have = new Set(n.columns.map((c) => c.name));
      const extra = inferred.get("model:" + n.name);
      if (extra && n.starBases.length) {
        extra.forEach((c) => {
          if (have.has(c)) return;
          n.columns.push({ name: c, deps: n.starBases.map((b) => ({ rel: b, col: c, ambiguous: n.starBases.length > 1 || undefined })), kind: "direct", expr: "* (via SELECT *)", dataType: "", origin: "inferred" });
          have.add(c);
          n.starBases.forEach((b) => note(b, c));
        });
      }
    }

    const openLoops = (n) => (n.parsed && !n.compiled && n.parsed.info.loops) || [];
    const catMemo = new Map();
    const catTypes = (n) => { if (!catMemo.has(n.name)) catMemo.set(n.name, new Map(mf.catalogCols(n.kind, n.name).map((c) => [c.name, c.dataType]))); return catMemo.get(n.name); };
    /* yml descriptions, types, tests merged on columns; yml-only columns added */
    nodes.forEach((n) => {
      const ycols = new Map((n.yml ? n.yml.columns : []).map((c) => [c.name, c]));
      n.columns.forEach((c) => {
        const y = ycols.get(c.name);
        c.description = y ? y.description : "";
        c.tests = y ? y.tests : [];
        if (c.dataType) c.typeOrigin = "sql cast";
        if (y && y.dataType && !c.dataType) { c.dataType = y.dataType; c.typeOrigin = "declared (YAML / manifest)"; }
        if (y && y.dataType) c.declaredType = y.dataType;
        c.documented = !!(y && y.description);
        if (mf) { const cc = catTypes(n).get(c.name); if (cc) { c.catalogType = cc; if (!c.dataType) { c.dataType = cc; c.typeOrigin = "catalog"; } } } // the warehouse type is kept apart: the test generator writes it in contracts
        ycols.delete(c.name);
      });
      ycols.forEach((y) => {
        const viaStar = n.starBases && n.starBases.length ? n.starBases.map((b) => ({ rel: b, col: y.name, ambiguous: n.starBases.length > 1 || undefined })) : [];
        const col = { name: y.name, deps: viaStar, kind: viaStar.length ? "direct" : "unknown", expr: viaStar.length ? "* (via SELECT *)" : "", dataType: y.dataType, declaredType: y.dataType || undefined, description: y.description, tests: y.tests, documented: !!y.description, origin: "yml" };
        n.columns.push(col);
        if (mf) { const cc = catTypes(n).get(col.name); if (cc) { col.catalogType = cc; if (!col.dataType) { col.dataType = cc; col.typeOrigin = "catalog"; } } }
        viaStar.forEach((d) => note(d.rel, d.col));
        if (!viaStar.length && n.kind !== "seed" && !(n.parsed && n.parsed.error) && !openLoops(n).length) { col.notProduced = true; n.warnings.push(`Column ${y.name} is declared in YAML but not produced by the SQL`); }
      });
      if (openLoops(n).length) n.warnings.push(`A Jinja {% for %} loop (${openLoops(n).map((l) => `${l.variable} in ${l.iterable}`).join("; ")}) builds columns that can only be known by running dbt: they are not listed here. Add target/manifest.json (run dbt compile) for the exact columns and their lineage.`);
      if (n.parsed && n.parsed.error) n.warnings.push(`The SQL could not be read, so the ${n.columns.length} column(s) of this model come from its YAML and have no lineage`);
    });

    /* type of a column that is a plain copy (select col / col as alias) of one parent column: same type as the parent.
       Anything computed (expression, aggregation...) without a cast or a declared type stays empty. */
    order.forEach((n) => {
      n.columns.forEach((c) => {
        if (c.dataType || !(c.kind === "direct" || c.kind === "rename") || c.deps.length !== 1 || c.deps[0].ambiguous) return;
        const d = c.deps[0];
        let t = "";
        if (d.rel.startsWith("model:")) { const pn = nodes.get(d.rel.slice(6)); const pc = pn && pn.columns.find((x) => x.name === d.col); t = pc ? pc.dataType : ""; }
        else if (d.rel.startsWith("source:")) { const so = sources.get(d.rel); const sc = so && so.columns.find((x) => x.name === d.col); t = sc ? sc.dataType : ""; }
        if (t) { c.dataType = t; c.typeOrigin = "inherited"; }
      });
    });

    /* ---- sources used */
    const usedSourceIds = new Set(); const undeclared = [];
    nodes.forEach((n) => (n.parsed ? n.parsed.info.sources : []).forEach((s) => {
      const id = `source:${s.source}.${s.table}`;
      usedSourceIds.add(id);
      if (!sources.has(id)) { sources.set(id, { id, source: s.source, table: s.table, identifier: s.table, description: "", sourceDescription: "", database: "", schema: s.source, loader: "", file: "", declared: false, columns: [], tests: [], usedBy: [], usedColumns: new Set(), tags: [], freshness: null, loadedAtField: "" }); undeclared.push(`source('${s.source}', '${s.table}') (used by ${n.name})`); }
      const so = sources.get(id); if (!so.usedBy.includes(n.name)) so.usedBy.push(n.name);
    }));
    if (undeclared.length) warnings.push(`${undeclared.length} source table(s) are used but not declared in any YAML file (their columns are unknown unless a later model uses them): ${undeclared.slice(0, 5).join("; ")}${undeclared.length > 5 ? "; …" : ""}`);
    inferred.forEach((set, rel) => { if (rel.startsWith("source:") && sources.has(rel)) set.forEach((c) => sources.get(rel).usedColumns.add(c)); });
    nodes.forEach((n) => n.columns.forEach((c) => c.deps.forEach((d) => { if (!d.rows && d.rel.startsWith("source:") && sources.has(d.rel)) sources.get(d.rel).usedColumns.add(d.col); })));
    sources.forEach((s) => { s.usedColumns = [...s.usedColumns].sort(); });
    mstat.sourcesTotal = sources.size; mstat.sourcesTyped = [...sources.values()].filter((s) => s.columns.some((c) => c.dataType)).length;

    /* ---- source freshness: thresholds (YAML / manifest) and, when target/sources.json is loaded, the last results */
    let freshResults = 0;
    if (freshObj && Array.isArray(freshObj.results)) {
      freshObj.results.forEach((r) => {
        const m = /^source\.[^.]+\.(.+)\.([^.]+)$/.exec(r.unique_id || ""); if (!m) return;
        const so = sources.get(`source:${m[1]}.${m[2]}`); if (!so) return;
        const cr = r.criteria || {};
        if (!so.freshness && (fmtPeriod(cr.warn_after) || fmtPeriod(cr.error_after))) so.freshness = { warnAfter: fmtPeriod(cr.warn_after), errorAfter: fmtPeriod(cr.error_after), filter: cr.filter || "", loadedAtField: so.loadedAtField };
        so.freshnessResult = { status: r.status || "", maxLoadedAt: r.max_loaded_at || "", snapshottedAt: r.snapshotted_at || "", ageSeconds: typeof r.max_loaded_at_time_ago_in_s === "number" ? Math.round(r.max_loaded_at_time_ago_in_s) : null, error: r.error || "" };
        freshResults++;
      });
    }
    mstat.freshnessResults = freshResults;

    /* ---- edges, downstream, depth */
    const edges = [];
    const downstream = new Map(); nodes.forEach((n) => downstream.set(n.name, []));
    nodes.forEach((n) => {
      n.upstream = []; n.upstreamSources = [];
      refsOf(n).forEach((r) => {
        if (nodes.has(r)) { edges.push({ from: "model:" + r, to: "model:" + n.name }); n.upstream.push(r); downstream.get(r).push(n.name); }
        else { n.warnings.push(`ref('${r}') points to a model that is not in this project (package or missing)`); n.upstream.push(r); }
      });
      (n.parsed ? n.parsed.info.sources : []).forEach((s) => { const id = `source:${s.source}.${s.table}`; edges.push({ from: id, to: "model:" + n.name }); n.upstreamSources.push(id); });
    });
    // a seed that loads the table a source points at (seed raw_customers, source raw.customers with identifier raw_customers):
    // dbt does not link them, but they are the same table, so the seed feeds every model that reads the source
    nodes.forEach((n) => {
      n.feedsSources = [];
      if (n.kind !== "seed") return;
      sources.forEach((so) => {
        if (lc(so.identifier || so.table) !== lc(n.tableName)) return;
        if (mf && n.dbSchema && so.schema && lc(n.dbSchema) !== lc(so.schema)) return; // the manifest says they live in different schemas
        edges.push({ from: "model:" + n.name, to: so.id, kind: "seed" });
        n.feedsSources.push(so.id); so.seed = n.name;
        so.usedBy.forEach((u) => { if (nodes.has(u) && !downstream.get(n.name).includes(u)) downstream.get(n.name).push(u); });
      });
    });
    nodes.forEach((n) => { n.downstream = downstream.get(n.name); n.isFinal = n.kind !== "seed" && n.downstream.length === 0; });
    const depthMemo = new Map();
    const depthOf = (name, guard) => {
      if (depthMemo.has(name)) return depthMemo.get(name);
      const n = nodes.get(name); if (!n || guard.has(name)) return 0;
      guard.add(name);
      let d = 1;
      n.upstream.forEach((u) => { d = Math.max(d, 1 + (nodes.has(u) ? depthOf(u, guard) : 0)); });
      if (!n.upstream.length && n.upstreamSources.length) d = 1;
      guard.delete(name); depthMemo.set(name, d); return d;
    };
    nodes.forEach((n) => { n.depth = depthOf(n.name, new Set()); });

    const upInfo = (name) => { const seen = new Set(), srcs = new Set(); const st = [name]; while (st.length) { const x = st.pop(); const n = nodes.get(x); if (!n) continue; n.upstreamSources.forEach((s) => srcs.add(s)); n.upstream.forEach((u) => { if (nodes.has(u) && !seen.has(u)) { seen.add(u); st.push(u); } }); } return { models: seen.size, sources: srcs.size }; };
    const transitiveDown = (name) => { const seen = new Set(); const st = [name]; while (st.length) { const x = st.pop(); (downstream.get(x) || []).forEach((y) => { if (!seen.has(y)) { seen.add(y); st.push(y); } }); } return seen.size; };

    /* ---- relationships (joins + yml relationship tests) */
    const label = (d) => (d.rel.startsWith("model:") ? d.rel.slice(6) : d.rel.startsWith("source:") ? d.rel.slice(7) : d.rel.replace(/^ext:/, "")) + "." + d.col;
    const relationships = [];
    nodes.forEach((n) => {
      n.joins.forEach((j) => relationships.push({
        model: n.name, kind: "join", joinType: j.type, joinedTable: j.table,
        left: j.left.deps.length ? [...new Set(j.left.deps.map(label))] : [j.left.text], right: j.right.deps.length ? [...new Set(j.right.deps.map(label))] : [j.right.text],
        condition: j.rawOn,
      }));
      const colTests = (cols) => cols.forEach((c) => (c.tests || []).forEach((t) => {
        if (t.name === "relationships" || /relationships$/.test(t.name)) {
          const to = refName(t.args.to) || (srcName(t.args.to) ? `${srcName(t.args.to).source}.${srcName(t.args.to).table}` : String(t.args.to || "?"));
          relationships.push({ model: n.name, kind: "test", joinType: "foreign key", joinedTable: to, left: [`${n.name}.${c.name}`], right: [`${to}.${t.args.field || "?"}`], condition: `relationships test: ${n.name}.${c.name} -> ${to}.${t.args.field || "?"}` });
        }
      }));
      colTests(n.columns);
    });

    /* ---- model objects for output */
    const models = [...nodes.values()].map((n) => ({
      name: n.name, kind: n.kind, path: n.path, layer: n.layer, folder: n.folder, materialization: n.materialization, description: n.description,
      tableName: n.tableName, aliased: n.aliased, relationName: n.relationName, schema: n.dbSchema, database: n.dbName,
      tags: n.tagList, uniqueKey: (n.incremental && n.incremental.uniqueKey) || n.configAll.unique_key || "", incremental: n.incremental ? Object.assign({}, n.incremental, { effective: n.incremental.strategy || ADAPTER_DEFAULT[lc(mstat.adapter)] || "", isDefault: !n.incremental.strategy }) : null,
      columns: n.columns, upstream: n.upstream, upstreamSources: n.upstreamSources, downstream: n.downstream, feedsSources: n.feedsSources, isFinal: n.isFinal, depth: n.depth,
      sql: n.sql, compiledSql: n.compiledSql || "", warnings: n.warnings, tests: n.tests, joins: n.joins, hasStar: n.starBases.length > 0, ymlFile: (n.yml && n.yml.file) || "", contract: !!(n.configAll.contract && n.configAll.contract.enforced),
      transitiveDownstream: transitiveDown(n.name), transitiveUpstream: upInfo(n.name).models, upstreamSourceCount: upInfo(n.name).sources,
    })).sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name));
    const modelMap = new Map(models.map((m) => [m.name, m]));
    const sourceList = [...sources.values()].sort((a, b) => a.id.localeCompare(b.id));
    const sourceMap = new Map(sourceList.map((s) => [s.id, s]));

    /* ---- statistics */
    const real = models.filter((m) => m.kind !== "seed");
    const count = (arr, f) => arr.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
    const allTests = (m) => m.tests.length + m.columns.reduce((a, c) => a + (c.tests ? c.tests.length : 0), 0);
    const stats = {
      models: models.filter((m) => m.kind === "model").length,
      snapshots: models.filter((m) => m.kind === "snapshot").length,
      seeds: models.filter((m) => m.kind === "seed").length,
      sourceTables: sourceList.length,
      sourceTablesUsed: sourceList.filter((s) => s.usedBy.length).length,
      sourceTablesUnused: sourceList.filter((s) => !s.usedBy.length).length,
      // a column declared in YAML that the SQL does not produce does not exist in the table: it is counted apart
      columns: real.reduce((a, m) => a + m.columns.filter((c) => !c.notProduced).length, 0),
      columnsNotProduced: real.reduce((a, m) => a + m.columns.filter((c) => c.notProduced).length, 0),
      columnsDocumented: real.reduce((a, m) => a + m.columns.filter((c) => c.documented && !c.notProduced).length, 0),
      modelsDocumented: real.filter((m) => m.description).length,
      tests: models.reduce((a, m) => a + allTests(m), 0) + sourceList.reduce((a, s) => a + s.tests.length + s.columns.reduce((b, c) => b + c.tests.length, 0), 0),
      finalModels: real.filter((m) => m.isFinal).length,
      maxDepth: real.reduce((a, m) => Math.max(a, m.depth), 0),
      edges: edges.length,
      relationships: relationships.length,
      byLayer: count(real, (m) => m.layer),
      byMaterialization: count(real, (m) => m.materialization),
      byIncrementalStrategy: count(real.filter((m) => m.incremental), (m) => m.incremental.strategy || (m.incremental.effective ? m.incremental.effective + " (default)" : "not set (adapter default)")),
      modelsWithoutTests: real.filter((m) => allTests(m) === 0).map((m) => m.name),
      modelsWithoutDescription: real.filter((m) => !m.description).map((m) => m.name),
      topDownstream: real.slice().sort((a, b) => b.transitiveDownstream - a.transitiveDownstream).slice(0, 8).filter((m) => m.transitiveDownstream > 0).map((m) => ({ name: m.name, n: m.transitiveDownstream })),
      topUpstream: real.slice().sort((a, b) => (b.upstream.length + b.upstreamSources.length) - (a.upstream.length + a.upstreamSources.length)).slice(0, 8).map((m) => ({ name: m.name, n: m.upstream.length + m.upstreamSources.length })),
      sourcesWithFreshness: sourceList.filter((s) => s.freshness).length,
      freshnessByStatus: count(sourceList.filter((s) => s.freshnessResult), (s) => s.freshnessResult.status || "unknown"),
      tagsCount: count(real.reduce((a, m) => a.concat(m.tags.map((t) => ({ t }))), []), (x) => x.t),
      sqlWarnings: real.reduce((a, m) => a + m.warnings.length, 0),
    };

    if (unresolvedDocs.size) warnings.push(`${unresolvedDocs.size} {{ doc() }} block(s) are used in descriptions but no {% docs %} block with that name was found in the .md files: ${[...unresolvedDocs].slice(0, 5).join(", ")}${unresolvedDocs.size > 5 ? ", …" : ""}.`);
    const result = { precision: mstat, project: { name: projectName, root: rootDir, dbtVersion: mstat.version || projectCfg["require-dbt-version"] || "", dbtRequire: [].concat(projectCfg["require-dbt-version"] || []).join(", "), adapter: mstat.adapter || "", profile: projectCfg.profile || "", packages, testKey: testKeys.data_tests ? "data_tests" : testKeys.tests ? "tests" : "" }, models, modelMap, sources: sourceList, sourceMap, edges, relationships, exposures, stats, warnings };
    result.trace = (model, col) => traceColumn(result, model, col);
    Object.defineProperty(result, "ymlTexts", { value: ymlTexts, enumerable: false }); // not exported nor kept in the browser: only used to add generated tests to these files
    return result;
  }

  /* ------------------------------------------------- column trace (upstream) */
  function traceColumn(result, modelName, colName, maxNodes) {
    maxNodes = maxNodes || 600;
    const nodes = new Map(), edges = [], leaves = [];
    const idOf = (rel, col) => rel + "." + col;
    const walk = (rel, col, depth, stack) => {
      const id = idOf(rel, col);
      if (nodes.has(id)) return id;
      if (nodes.size > maxNodes) return id;
      const base = { id, rel, col, depth, deps: [] };
      if (rel.startsWith("model:")) {
        const m = result.modelMap.get(rel.slice(6));
        base.label = rel.slice(6); base.tableName = (m && m.tableName) || base.label; base.type = m ? (m.kind === "seed" ? "seed" : "model") : "ext";
        if (col === "*") base.rows = true; // the rows of this relation (count(*) & co), not one of its columns
        const c = col === "*" ? null : m && m.columns.find((x) => x.name === col);
        if (c) { base.kind = c.kind; base.expr = c.expr; base.dataType = c.dataType; base.description = c.description; base.inner = c.inner; base.branches = c.branches; if (c.missing && c.missing.length) base.missing = c.missing; }
        nodes.set(id, base);
        if (!m || m.kind === "seed") { leaves.push(base); return id; }
        if (stack.has(id)) return id;
        stack.add(id);
        // the rows of a model come from the rows of the models and sources it reads
        const deps = c ? c.deps : col === "*" && m ? m.upstream.filter((u) => result.modelMap.has(u)).map((u) => ({ rel: "model:" + u, col: "*", rows: true })).concat((m.upstreamSources || []).map((x) => ({ rel: x, col: "*", rows: true }))) : [];
        if (!deps.length) leaves.push(Object.assign(base, { type: base.type === "model" ? "model-noparent" : base.type }));
        deps.forEach((d) => { const pid = walk(d.rel, d.col, depth + 1, stack); edges.push({ from: pid, to: id, kind: c ? c.kind : "rows", ambiguous: !!d.ambiguous }); base.deps.push(pid); });
        stack.delete(id);
        return id;
      }
      base.label = rel.startsWith("source:") ? rel.slice(7) : rel.replace(/^ext:/, "");
      const so = rel.startsWith("source:") && result.sourceMap ? result.sourceMap.get(rel) : null;
      base.tableName = so ? `${so.source}.${so.identifier || so.table}` : base.label;
      const sc = so && so.columns.find((x) => x.name === col);
      if (sc && sc.dataType) base.dataType = sc.dataType;
      if (col === "*") base.rows = true;
      base.type = rel.startsWith("source:") ? "source" : "ext";
      nodes.set(id, base); leaves.push(base);
      return id;
    };
    const rootId = walk("model:" + modelName, colName, 0, new Set());
    // layer = longest distance from a leaf, so sources sit on the left
    const layer = new Map();
    const lay = (id, guard) => {
      if (layer.has(id)) return layer.get(id);
      if (guard.has(id)) return 0;
      guard.add(id);
      const n = nodes.get(id);
      const l = n.deps.length ? 1 + Math.max(...n.deps.map((d) => lay(d, guard))) : 0;
      guard.delete(id); layer.set(id, l); return l;
    };
    nodes.forEach((n, id) => { n.layer = lay(id, new Set()); });
    return { root: rootId, nodes: [...nodes.values()], edges, leaves: leaves.filter((l) => l.type === "source" || l.type === "seed" || l.type === "ext") };
  }

  /* one row per (target column, source column) with a readable path */
  function lineageRows(result, onlyFinal) {
    const rows = [];
    result.models.filter((m) => m.kind !== "seed" && (!onlyFinal || m.isFinal)).forEach((m) => {
      m.columns.forEach((c) => {
        const t = traceColumn(result, m.name, c.name, 300);
        const byId = new Map(t.nodes.map((n) => [n.id, n]));
        const pathTo = (leaf) => { // first path from the target down to this leaf
          const path = [];
          const dfs = (id, seen) => {
            const n = byId.get(id); path.push(n);
            if (id === leaf.id) return true;
            for (const d of n.deps) if (!seen.has(d)) { seen.add(d); if (dfs(d, seen)) return true; }
            path.pop(); return false;
          };
          dfs(t.root, new Set([t.root]));
          return path;
        };
        if (!t.leaves.length) { rows.push({ model: m.name, column: c.name, sourceTable: "", sourceColumn: "", path: "", tablePath: "", types: "", transformations: c.kind, expression: c.expr }); return; }
        t.leaves.forEach((leaf) => {
          const p = pathTo(leaf);
          rows.push({
            model: m.name, column: c.name, sourceTable: leaf.label, sourceTableName: leaf.tableName || leaf.label, sourceColumn: leaf.col,
            path: p.slice().reverse().map((n) => `${n.label}.${n.col}`).join(" -> "),
            types: p.slice().reverse().map((n) => n.dataType || "?").join(" -> "),
            tablePath: p.slice().reverse().map((n) => `${n.tableName || n.label}.${n.col}`).join(" -> "),
            transformations: [...new Set(p.filter((n) => n.kind && n.type === "model").map((n) => n.kind))].join(", "),
            expression: c.expr,
            steps: p.slice().reverse().map((n) => ({ table: n.label, tableName: n.tableName || n.label, col: n.col, type: n.dataType || "", kind: n.type === "model" ? n.kind || "" : "", expr: n.type === "model" ? n.expr || "" : "", inner: n.inner, branches: n.branches, nodeType: n.type, layer: n.layer || "" })),
          });
        });
      });
    });
    return rows;
  }

  /* ---- impact analysis: what is downstream of a source table / model / column */
  const fwdCache = new WeakMap();
  function forwardGraph(result) {
    if (fwdCache.has(result)) return fwdCache.get(result);
    const fwd = new Map();
    result.models.forEach((m) => m.columns.forEach((c) => c.deps.forEach((d) => {
      const k = d.rel + "|" + d.col;
      if (!fwd.has(k)) fwd.set(k, []);
      fwd.get(k).push({ model: m.name, col: c.name });
    })));
    const down = new Map();
    result.edges.forEach((e) => { if (!down.has(e.from)) down.set(e.from, []); down.get(e.from).push(e.to); });
    // the rows ("*") of a model depend on the rows of everything it reads: count(*) downstream is reached through them
    result.edges.forEach((e) => {
      if (!e.to.startsWith("model:")) return;
      const k = e.from + "|*";
      if (!fwd.has(k)) fwd.set(k, []);
      fwd.get(k).push({ model: e.to.slice(6), col: "*" });
    });
    const g = { fwd, down };
    fwdCache.set(result, g);
    return g;
  }
  function impact(result, rel, col) {
    const { fwd, down } = forwardGraph(result);
    // model level: every model reachable through ref/source edges
    const hops = new Map(), pred = new Map(); let frontier = [rel], level = 0; const seen = new Set([rel]);
    while (frontier.length) {
      level++; const next = [];
      frontier.forEach((x) => (down.get(x) || []).forEach((y) => { if (!seen.has(y)) { seen.add(y); if (y.startsWith("model:")) hops.set(y.slice(6), level); pred.set(y, x); next.push(y); } }));
      frontier = next;
    }
    // column level: every column whose value is built from the target
    let seeds = [];
    if (col) seeds = [col];
    else if (rel.startsWith("model:")) { const m = result.modelMap.get(rel.slice(6)); seeds = m ? m.columns.map((c) => c.name) : []; }
    else { const s = result.sourceMap.get(rel); seeds = s ? [...new Set(s.columns.map((c) => c.name).concat(s.usedColumns))] : []; }
    if (!col) seeds.push("*"); // the whole table changes: what counts its rows is affected too
    const cols = new Map(); // "model|col" -> {model, col, hops, from}
    // a seed behind a source: its columns are the source's columns
    const tm = rel.startsWith("model:") ? result.modelMap.get(rel.slice(6)) : null;
    const bridged = [rel].concat(tm && tm.feedsSources ? tm.feedsSources : []);
    let fr = []; bridged.forEach((r) => seeds.forEach((c) => fr.push({ key: r + "|" + c, h: 0, from: c }))); const vis = new Set(fr.map((x) => x.key));
    while (fr.length) {
      const next = [];
      fr.forEach((x) => (fwd.get(x.key) || []).forEach((t) => {
        const k = "model:" + t.model + "|" + t.col;
        if (vis.has(k)) return; vis.add(k);
        if (t.col !== "*") cols.set(t.model + "|" + t.col, { model: t.model, col: t.col, hops: x.h + 1, from: x.from === "*" ? "(rows)" : x.from });
        next.push({ key: k, h: x.h + 1, from: x.from });
      }));
      fr = next;
    }
    const byModel = new Map();
    cols.forEach((c) => { if (!byModel.has(c.model)) byModel.set(c.model, []); byModel.get(c.model).push(c); });
    const pathTo = (name) => { const out = []; let x = "model:" + name; while (x && x !== rel) { out.unshift(x.replace(/^(model|source):/, "")); x = pred.get(x); } return out; };
    const mk = (name, viaColumns) => { const m = result.modelMap.get(name); return { name, path: pathTo(name), exposures: (result.exposures || []).filter((e) => e.dependsOn.includes(name)).map((e) => e.name), hops: hops.get(name) || 0, isFinal: !!(m && m.isFinal), layer: m ? m.layer : "", kind: m ? m.kind : "", viaColumns, columns: (byModel.get(name) || []).sort((a, b) => a.hops - b.hops || a.col.localeCompare(b.col)) }; };
    let models, also = [];
    if (col) {
      models = [...byModel.keys()].map((n) => mk(n, true));
      also = [...hops.keys()].filter((n) => !byModel.has(n)).map((n) => mk(n, false));
    } else models = [...hops.keys()].map((n) => mk(n, byModel.has(n)));
    const order = (a, b) => a.hops - b.hops || a.name.localeCompare(b.name);
    models.sort(order); also.sort(order);
    const names = new Set(models.map((m) => m.name));
    if (rel.startsWith("model:")) names.add(rel.slice(6)); // exposures that read the selected model itself
    const exposures = (result.exposures || []).filter((e) => e.dependsOn.some((d) => names.has(d) || ("source:" + d) === rel));
    return { target: rel, column: col || "", models, also, finals: models.filter((m) => m.isFinal).map((m) => m.name), columnCount: cols.size, exposures };
  }

  /* ---- upstream: everything a model (or one of its columns) is built from */
  function upstream(result, rel, col) {
    const up = new Map();
    result.edges.forEach((e) => { if (!up.has(e.to)) up.set(e.to, []); up.get(e.to).push(e.from); });
    const hops = new Map(), succ = new Map(); let fr = [rel], lv = 0; const seen = new Set([rel]);
    while (fr.length) { lv++; const next = []; fr.forEach((x) => (up.get(x) || []).forEach((y) => { if (!seen.has(y)) { seen.add(y); hops.set(y, lv); succ.set(y, x); next.push(y); } })); fr = next; }
    const cols = new Map(); // rel -> Set(col)
    const m = rel.startsWith("model:") ? result.modelMap.get(rel.slice(6)) : null;
    const targets = !m ? [] : col ? [col] : m.columns.map((c) => c.name);
    targets.forEach((c) => result.trace(m.name, c).nodes.forEach((n) => { if (n.rel !== rel) { if (!cols.has(n.rel)) cols.set(n.rel, new Set()); cols.get(n.rel).add(n.col); } }));
    const label = (x) => x.replace(/^(model|source):/, "");
    const pathFrom = (x) => { const out = []; let y = x; while (y) { out.push(label(y)); y = succ.get(y); } return out; };
    const items = [...hops.keys()].map((id) => {
      const mm = id.startsWith("model:") ? result.modelMap.get(id.slice(6)) : null;
      return { id, name: label(id), type: id.startsWith("source:") ? "source" : mm && mm.kind === "seed" ? "seed" : "model", layer: mm ? mm.layer : "", hops: hops.get(id), path: pathFrom(id), columns: [...(cols.get(id) || [])].sort() };
    }).filter((x) => !col || x.columns.length).sort((a, b) => a.hops - b.hops || a.name.localeCompare(b.name));
    return { target: rel, column: col || "", items, columnCount: [...cols.values()].reduce((a, s) => a + s.size, 0) };
  }

  /* ---- sharing: plain-data snapshot of an analysis, and the way back (used by the interactive HTML viewer) */
  function serialize(result, opts) {
    const includeSql = !opts || opts.includeSql !== false;
    return {
      precision: result.precision, diff: result.diff,
      project: result.project, stats: result.stats, warnings: result.warnings, edges: result.edges, relationships: result.relationships, exposures: result.exposures,
      sources: result.sources,
      models: result.models.map((m) => Object.assign({}, m, { sql: includeSql ? m.sql : "", compiledSql: includeSql ? m.compiledSql || "" : "" })),
      meta: { generatedAt: new Date().toISOString(), includeSql: includeSql },
    };
  }
  function rehydrate(data) {
    const result = Object.assign({}, data);
    result.modelMap = new Map(data.models.map((m) => [m.name, m]));
    result.sourceMap = new Map(data.sources.map((x) => [x.id, x]));
    result.trace = (model, col) => traceColumn(result, model, col);
    return result;
  }

  const api = { analyze, traceColumn, lineageRows, impact, upstream, serialize, rehydrate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.project = api;
})(typeof window !== "undefined" ? window : globalThis);
