/* Test generator: finds the models and columns of a dbt project that have no tests and proposes generic tests for them,
   each with the reason it was proposed. The tests are written as YAML: a new file for the models that have no YAML entry yet,
   and lines added to the existing YAML files for the others (dbt refuses two entries for the same model). Existing lines and
   tests are never changed or removed. Everything runs in the browser. */
(function (root) {
  "use strict";
  const D = root.DbtDoc || {};
  const I = () => (root.DbtDoc && root.DbtDoc.i18n) || { t: (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (v && k in v ? v[k] : m)) };
  const lc = (s) => String(s || "").toLowerCase();
  const base = (name) => lc(name).split(".").pop(); // dbt_utils.accepted_range -> accepted_range

  /* --------------------------------------------------------------- naming */
  const PREFIX = /^(?:[a-z0-9]+_+)??(stg|staging|base|int|intermediate|fct|fact|dim|mart|marts|rpt|report|agg|obt|snp|snap)_+/; // also after a project prefix: diag_stg_sites
  function entityOf(model) { // stg_shop__orders -> orders ; fct_orders -> orders ; proj_dim_sites -> sites
    let n = lc(model).replace(PREFIX, "");
    if (n.includes("__")) n = n.split("__").pop();
    return n;
  }
  function singular(w) {
    if (/ies$/.test(w)) return w.slice(0, -3) + "y";
    if (/(ss|us|is)$/.test(w)) return w;
    if (/(ch|sh|x|ses|zes)$/.test(w.slice(0, -1)) && /es$/.test(w)) return w.slice(0, -2);
    if (/s$/.test(w)) return w.slice(0, -1);
    return w;
  }
  /* how keys are named: order_id, order_key... and, in many warehouses, id_order, cd_site, code_site, num_order, no_order */
  const KEY_TOK = ["id", "key", "sk", "pk", "code", "cd", "num", "numero", "no", "nr", "idt", "cle"];
  const KEY_SUFFIX = new RegExp("_(" + KEY_TOK.join("|") + ")$"), KEY_PREFIX = new RegExp("^(" + KEY_TOK.join("|") + ")_");
  const isKeyName = (c) => { const n = lc(c); return n === "id" || KEY_SUFFIX.test(n) || KEY_PREFIX.test(n); };
  const keyEntity = (c) => lc(c).replace(KEY_SUFFIX, "").replace(KEY_PREFIX, ""); // id_site, site_id, cd_site -> site
  function keyNames(ent) { // the names the key of a model about ent can have, the usual ones first
    const sg = singular(ent), last = singular(ent.split("_").pop()), forms = [...new Set([sg, ent, last])];
    const out = [`${sg}_id`, `${ent}_id`, `${sg}_key`, `${sg}_sk`, `${sg}_pk`, "id", `${last}_id`];
    KEY_TOK.forEach((tk) => forms.forEach((f) => { out.push(`${tk}_${f}`, `${f}_${tk}`); }));
    return [...new Set(out)];
  }

  /* ------------------------------------------------------- existing tests */
  function existing(m) { // column name -> Set of test base names; model level -> Set
    const cols = new Map(), model = new Set();
    m.columns.forEach((c) => cols.set(lc(c.name), new Set((c.tests || []).map((t) => base(t.name)))));
    (m.tests || []).forEach((t) => {
      const cn = t.args && (t.args.column_name || t.args.column);
      if (cn && typeof cn === "string") { const k = lc(cn); if (!cols.has(k)) cols.set(k, new Set()); cols.get(k).add(base(t.name)); }
      else model.add(base(t.name));
    });
    return { cols, model, has: (c, n) => !!(cols.get(lc(c)) && cols.get(lc(c)).has(n)) };
  }
  const modelTestCount = (m) => (m.tests || []).length + m.columns.reduce((a, c) => a + ((c.tests || []).length), 0);

  /* ------------------------------------------------------- SQL fragments */
  const STR = "'(?:[^']|'')*'";
  const strVal = (x) => x.trim().slice(1, -1).replace(/''/g, "'");
  /* case status when 'a' then ... / case when status = 'a' then ... when status in ('b', 'c') then ... end:
     the input column and the values the CASE knows (null when the CASE does something else) */
  function caseMapping(c) {
    const e = String(c.expr || "").trim();
    if (!/^case\b[\s\S]*\bend$/i.test(e) || (e.match(/\bcase\b/gi) || []).length !== 1) return null;
    const hasElse = /\belse\b/i.test(e) && !/\belse\s+null\s+end$/i.test(e);
    let ref = null; const values = [];
    const simple = e.match(/^case\s+([A-Za-z_][\w.]*)\s+when\b/i);
    const whens = [...e.matchAll(/\bwhen\s+([\s\S]*?)\s+then\b/gi)].map((x) => x[1].trim());
    if (!whens.length) return null;
    for (const w of whens) {
      let r, vals;
      if (simple) { r = simple[1]; if (!new RegExp("^" + STR + "(\\s*,\\s*" + STR + ")*$").test(w)) return null; vals = w.split(/\s*,\s*(?=')/); }
      else {
        let m = w.match(new RegExp("^([A-Za-z_][\\w.]*)\\s*=\\s*(" + STR + ")$"));
        if (m) { r = m[1]; vals = [m[2]]; }
        else { m = w.match(new RegExp("^([A-Za-z_][\\w.]*)\\s+in\\s*\\(\\s*(" + STR + "(?:\\s*,\\s*" + STR + ")*)\\s*\\)$", "i")); if (!m) return null; r = m[1]; vals = m[2].split(/\s*,\s*(?=')/); }
      }
      r = lc(r.split(".").pop());
      if (ref && ref !== r) return null;
      ref = r; vals.forEach((v) => { const x = strVal(v); if (!values.includes(x)) values.push(x); });
    }
    const d = (c.deps || []).filter((x) => lc(x.col) === ref);
    if (d.length !== 1 || !/^(model|source):/.test(d[0].rel)) return null;
    return { rel: d[0].rel.replace(/^model:/, ""), relId: d[0].rel, col: d[0].col, values, hasElse };
  }
  const isSurrogate = (expr) => /\b(generate_surrogate_key|surrogate_key)\s*\(/i.test(String(expr || ""));

  /* ---------------------------------------------------------- the rules */
  function suggest(result, opts) {
    const chosenKeys = (opts && opts.keys) || new Map(); // model (or source:src.table) -> the columns the person chose as its key ([] = no key)
    const chosenOf = (id) => { if (!chosenKeys.has(id)) return null; const v = chosenKeys.get(id); return Array.isArray(v) ? v : v ? [v] : []; };
    const t = I().t;
    const models = result.models.filter((m) => m.kind === "model");
    const hasUtils = (result.project.packages || []).some((p) => /dbt_utils|dbt-utils/i.test(p)) || result.models.some((m) => /\bdbt_utils\./.test(m.sql || ""));
    const hasExpect = (result.project.packages || []).some((p) => /dbt_expectations|dbt-expectations/i.test(p));
    const keys = new Map(); // model -> Map(col -> how the key was found)
    const proposals = [], skipped = [], keyless = [], typesUnknown = [];
    const add = (m, column, test, args, reason, vars, opts) => {
      opts = opts || {};
      const has = opts.needs === "dbt_utils" ? hasUtils : opts.needs === "dbt_expectations" ? hasExpect : true;
      proposals.push({ id: [m.isSource ? "source:" + m.name : m.name, column || "", test].join("|"), model: m.name, isSource: !!m.isSource, rel: m.isSource ? m.rel : "model:" + m.name, column, test, args: args || {}, reason, vars: vars || {}, confidence: opts.confidence || "high", needs: opts.needs || "", group: opts.group || "tests", selected: opts.selected !== false && (has || !!opts.wanted) });
    };
    /* the declared sources, seen as tables to test: their columns are the declared ones and the ones the models read */
    // without the source tables (the person's choice), the keys are found and tested on the models that read them
    const srcs = (opts && opts.sources === false ? [] : result.sources || []).filter((x) => x.declared && x.file).map((x) => {
      const names = new Map(); x.columns.forEach((c) => names.set(lc(c.name), c)); (x.usedColumns || []).forEach((n) => { if (!names.has(lc(n))) names.set(lc(n), { name: n, tests: [] }); });
      return { src: x, name: `${x.source}.${x.table}`, rel: x.id, isSource: true, columns: [...names.values()].map((c) => ({ name: c.name, kind: "direct", deps: [], tests: c.tests || [] })), tests: x.tests || [] };
    });
    const srcByRel = new Map(srcs.map((x) => [lc(x.rel), x]));
    const keyFor = (rel) => keys.get(rel.startsWith("source:") ? (srcByRel.get(lc(rel)) || {}).rel || rel : rel.replace(/^model:/, ""));
    const upstreamSet = (name) => { const seen = new Set(), st = [name]; while (st.length) { const m = result.modelMap.get(st.pop()); if (!m) continue; m.upstream.forEach((u) => { if (!seen.has(u)) { seen.add(u); st.push(u); } }); } return seen; };
    const uniqueTested = (rel, col) => { const k = keyFor(rel); return !!(k && [...k.keys()].some((x) => lc(x) === lc(col))); }; // tested unique, or proposed as a key
    const upSources = (name) => { const out = new Set(); [name, ...upstreamSet(name)].forEach((n) => { const m = result.modelMap.get(n); if (m) (m.upstreamSources || []).forEach((r) => out.add(lc(r))); }); return out; };
    const ordered = models.slice().sort((a, b) => a.depth - b.depth);
    const composite = new Map(); // model or source id -> { cols, why, model }: a key made of several columns
    const keysInfo = []; // the key of each table and model as the page shows it, to check or correct
    // the side of a join that belongs to the joined table, and the other side
    const joinSides = (j) => {
      const names = (j.aliases || [j.table]).map(lc), qual = (x) => { const b = lc(x.text).split("."); return b.length > 1 ? b[b.length - 2].replace(/"/g, "") : ""; };
      const side = [j.left, j.right].find((x) => names.includes(qual(x))) || null;
      return { side, other: side === j.left ? j.right : side ? j.left : null, names };
    };
    // a table joined on several columns at once (a.x = b.x AND a.y = b.y) is probably keyed by those columns
    const joinCombos = new Map(); // lc rel -> { cols, model }
    models.forEach((m) => {
      const groups = new Map();
      (m.joins || []).forEach((j) => {
        const { side, other, names } = joinSides(j);
        if (!side || (side.deps || []).length !== 1 || !other || (other.deps || []).length !== 1 || /\bor\b/i.test(j.rawOn || "")) return;
        const id = (j.rawOn || "") + "|" + names.join(",");
        if (!groups.has(id)) groups.set(id, []); groups.get(id).push(side.deps[0]);
      });
      groups.forEach((list) => {
        const rels = [...new Set(list.map((d) => lc(d.rel)))], cols = [...new Set(list.map((d) => d.col))];
        if (rels.length === 1 && cols.length >= 2 && cols.length <= 4 && !joinCombos.has(rels[0])) joinCombos.set(rels[0], { cols, model: m.name });
      });
    });
    const existingCombo = (x) => { const tt = (x.tests || []).find((t2) => base(t2.name) === "unique_combination_of_columns"); const c = tt && tt.args && tt.args.combination_of_columns; return Array.isArray(c) && c.length ? c.map(String) : null; };
    const COMBO = {
      chosen: ["You chose {cols} as the key: there should be one row per combination of these columns.", "high", true],
      unique_key: ["The incremental unique_key is {cols}: there should be one row per combination of these columns.", "high", true],
      group: ["The query groups by {cols}: there should be one row per combination of these columns.", "medium", false],
      join: ["{model} joins this table on {cols} together: there should be one row per combination, otherwise the join repeats rows.", "medium", false],
    };
    const addCombo = (target, ex, comp) => {
      const w = COMBO[comp.why]; if (!w) return; // an existing test: nothing to add
      const vars = { cols: comp.cols.join(", "), model: comp.model || "" };
      if (!ex.model.has("unique_combination_of_columns")) add(target, null, "dbt_utils.unique_combination_of_columns", { combination_of_columns: comp.cols }, w[0], vars, { needs: "dbt_utils", confidence: w[1], wanted: comp.why === "chosen" }); // a key the person chose stays ticked even without dbt_utils: the page says to install it
      if (w[2]) comp.cols.forEach((c) => { if (!ex.has(c, "not_null")) add(target, c, "not_null", {}, "{col} is part of the key ({cols}): it must never be empty.", Object.assign({ col: c }, vars), { confidence: w[1] }); });
    };
    const pickCols = (pick, byName) => pick.map(byName).filter(Boolean).map((c) => c.name);

    /* 0. the keys of the source tables: an existing unique test, a column named after the table, or the column a staging
       model copies as is from that table alone and whose name says it is the key of the model */
    const sourcesKeyless = [];
    const SWHY = {
      existing: ["{col} is already tested unique: a key should also never be empty.", "high"],
      chosen: ["You chose {col} as the key of this table: each value must appear once.", "high"],
      name: ["{col} is named after the table ({entity}): it is probably its primary key.", "medium"],
      id: ["{col} is the usual name of a primary key: it probably identifies one row.", "medium"],
      downstream: ["{col} is copied as is into {model}, whose key it is by its name: it probably identifies one row of this table.", "medium"],
    };
    srcs.forEach((S) => {
      const ex = existing(S), k = new Map(), byName = (n) => S.columns.find((c) => lc(c.name) === lc(n));
      S.columns.forEach((c) => { if (ex.has(c.name, "unique")) k.set(c.name, { why: "existing" }); });
      const pick = chosenOf(S.rel), ec = existingCombo(S);
      if (pick) { const pc = pickCols(pick, byName); if (pc.length === 1) { if (!k.has(pc[0])) k.set(pc[0], { why: "chosen" }); } else if (pc.length > 1) composite.set(S.rel, { cols: pc, why: "chosen" }); }
      else if (ec && !k.size) composite.set(S.rel, { cols: ec, why: "existing" });
      if (!k.size && !pick && !composite.has(S.rel)) {
        const ents = [...new Set([entityOf(S.src.table), entityOf(S.src.identifier || S.src.table)])];
        const hit = ents.map((e) => keyNames(e).map(byName).find(Boolean)).find(Boolean);
        if (hit) k.set(hit.name, { why: lc(hit.name) === "id" ? "id" : "name", entity: ents[0] });
      }
      if (!k.size && !pick && !composite.has(S.rel)) models.forEach((m) => {
        if (k.size || m.upstream.length || (m.upstreamSources || []).length !== 1 || lc(m.upstreamSources[0]) !== lc(S.rel) || (m.joins || []).length || /\bgroup\s+by\b/i.test(m.compiledSql || m.sql || "")) return;
        const c = keyNames(entityOf(m.name)).map((n) => m.columns.find((x) => lc(x.name) === lc(n))).find(Boolean);
        if (!c || !["direct", "rename", "cast"].includes(c.kind) || (c.deps || []).length !== 1 || lc(c.deps[0].rel) !== lc(S.rel)) return;
        const sc = byName(c.deps[0].col); if (sc) k.set(sc.name, { why: "downstream", model: m.name });
      });
      if (!k.size && !pick && !composite.has(S.rel)) { const jc = joinCombos.get(lc(S.rel)), pc = jc && pickCols(jc.cols, byName); if (pc && pc.length === jc.cols.length) composite.set(S.rel, { cols: pc, why: "join", model: jc.model }); }
      keys.set(S.rel, k);
      const comp = composite.get(S.rel); if (comp) addCombo(S, ex, comp);
      if (!k.size && !comp && !pick) sourcesKeyless.push(S.name);
      keysInfo.push({ id: S.rel, label: S.name, isSource: true, cols: comp ? comp.cols : [...k.keys()], why: comp ? comp.why : k.size ? [...k.values()][0].why : "", chosen: !!pick, columns: S.columns.map((c) => c.name) });
      k.forEach((info, col) => {
        const [reason, confidence] = SWHY[info.why], vars = { col, entity: info.entity || "", model: info.model || "" };
        if (!ex.has(col, "unique")) add(S, col, "unique", {}, reason, vars, { confidence });
        if (!ex.has(col, "not_null")) add(S, col, "not_null", {}, info.why === "existing" ? reason : "A primary key must never be empty.", vars, { confidence });
      });
    });

    /* 1. primary keys, model by model from the sources to the final models (a key can be inherited) */
    ordered.forEach((m) => {
      const ex = existing(m), cols = m.columns.filter((c) => !c.notProduced), k = new Map();
      const byName = (n) => cols.find((c) => lc(c.name) === lc(n));
      cols.forEach((c) => { if (ex.has(c.name, "unique")) k.set(c.name, { why: "existing" }); });
      if (m.materialization === "ephemeral") { keys.set(m.name, k); skipped.push({ model: m.name, why: "ephemeral" }); return; }
      const pick = chosenOf(m.name), ec = existingCombo(m);
      if (pick) { const pc = pickCols(pick, byName); if (pc.length === 1) { if (!k.has(pc[0])) k.set(pc[0], { why: "chosen" }); } else if (pc.length > 1) composite.set(m.name, { cols: pc, why: "chosen" }); }
      else if (ec && !k.size) composite.set(m.name, { cols: ec, why: "existing" });
      const detect = !pick && !composite.has(m.name);
      const grouped = /\bgroup\s+by\b/i.test(m.compiledSql || m.sql || "");
      // the key declared for incremental updates
      const uk = m.uniqueKey; const ukList = Array.isArray(uk) ? uk : uk ? String(uk).replace(/^\[|\]$/g, "").split(",").map((x) => x.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean) : [];
      if (detect && ukList.length === 1 && byName(ukList[0])) k.set(byName(ukList[0]).name, { why: "unique_key" });
      if (detect && ukList.length > 1 && ukList.every(byName)) composite.set(m.name, { cols: ukList.map((x) => byName(x).name), why: "unique_key" });
      // a surrogate key built by dbt_utils
      if (detect) cols.forEach((c) => { if (isSurrogate(c.expr) && !k.has(c.name)) k.set(c.name, { why: "surrogate" }); });
      // the key of the only table the model reads, kept as it is
      const inputs = m.upstream.length + (m.upstreamSources || []).length;
      if (detect && inputs === 1 && !(m.joins || []).length && !grouped && !cols.some((c) => c.kind === "union")) {
        cols.forEach((c) => {
          if (k.has(c.name) || !["direct", "rename", "cast"].includes(c.kind) || (c.deps || []).length !== 1) return;
          const d = c.deps[0];
          if (uniqueTested(d.rel, d.col)) k.set(c.name, { why: "inherited", from: `${d.rel.replace(/^(model|source):/, "")}.${d.col}` });
        });
        // a key of several columns, all copied as they are: the model keeps it too
        const inRel = m.upstream.length ? "model:" + m.upstream[0] : m.upstreamSources[0], upComp = composite.get(inRel.startsWith("source:") ? ((srcByRel.get(lc(inRel)) || {}).rel || inRel) : inRel.slice(6));
        if (!k.size && upComp) {
          const mapped = upComp.cols.map((uc) => cols.find((c) => ["direct", "rename", "cast"].includes(c.kind) && (c.deps || []).length === 1 && lc(c.deps[0].rel) === lc(inRel) && lc(c.deps[0].col) === lc(uc)));
          if (mapped.every(Boolean)) composite.set(m.name, { cols: mapped.map((c) => c.name), why: "inherited", from: inRel.replace(/^(model|source):/, "") });
        }
      }
      // FROM a LEFT JOIN b ON b.key = a.x: each join meets at most one row, so the model keeps one row per row of a and its key
      const joins = m.joins || [];
      if (detect && !k.size && joins.length && !grouped && !cols.some((c) => c.kind === "union")) {
        const joined = new Set(); let safe = true;
        joins.forEach((j) => {
          const { side, other } = joinSides(j);
          const one = side && (side.deps || []).length === 1 ? side.deps[0] : null;
          if (!["left", "inner"].includes(lc(j.type)) || !one || /\b(and|or)\b/i.test(j.rawOn || "") || !(other && (other.deps || []).length === 1) || !uniqueTested(one.rel, one.col)) safe = false;
          else joined.add(one.rel);
        });
        if (safe) cols.forEach((c) => {
          if (k.has(c.name) || !["direct", "rename", "cast"].includes(c.kind) || (c.deps || []).length !== 1) return;
          const d = c.deps[0];
          if (!joined.has(d.rel) && uniqueTested(d.rel, d.col)) k.set(c.name, { why: "joined", from: `${d.rel.replace(/^(model|source):/, "")}.${d.col}` });
        });
      }
      // the column named after the model (orders -> order_id)
      if (detect && !k.size && !composite.has(m.name)) {
        const ent = entityOf(m.name);
        const hit = keyNames(ent).map(byName).find(Boolean);
        if (hit && !(grouped && hit.kind !== "direct" && hit.kind !== "rename")) k.set(hit.name, { why: lc(hit.name) === "id" ? "id" : "name", entity: ent });
      }
      // a query grouped by one column has one row per value of that column
      if (detect && !k.size && !composite.has(m.name) && grouped) {
        const plain = cols.filter((c) => c.kind !== "aggregation"), agg = cols.filter((c) => c.kind === "aggregation");
        if (agg.length && plain.length === 1) k.set(plain[0].name, { why: "grain" });
        else if (agg.length && plain.length >= 2 && plain.length <= 4) composite.set(m.name, { cols: plain.map((c) => c.name), why: "group" });
      }
      if (detect && !k.size && !composite.has(m.name)) { const jc = joinCombos.get(lc("model:" + m.name)), pc = jc && pickCols(jc.cols, byName); if (pc && pc.length === jc.cols.length) composite.set(m.name, { cols: pc, why: "join", model: jc.model }); }
      keys.set(m.name, k);
      const comp = composite.get(m.name); if (comp) addCombo(m, ex, comp);
      if (!k.size && !comp && !pick) keyless.push(m.name);
      keysInfo.push({ id: m.name, label: m.name, isSource: false, cols: comp ? comp.cols : [...k.keys()], why: comp ? comp.why : k.size ? [...k.values()][0].why : "", chosen: !!pick, columns: cols.map((c) => c.name) });
      const WHY = {
        unique_key: ["{col} is the unique_key of this incremental model: each value must appear once.", "high"],
        surrogate: ["{col} is a surrogate key built with generate_surrogate_key: it identifies one row.", "high"],
        inherited: ["{col} keeps the key of {from}, which is tested unique, and the model reads only that table without join or GROUP BY.", "high"],
        name: ["{col} is named after the model ({entity}): it is probably its primary key.", "medium"],
        id: ["{col} is the usual name of a primary key: it probably identifies one row.", "medium"],
        grain: ["The query groups by {col}: there is one row per value.", "high"],
        existing: ["{col} is already tested unique: a key should also never be empty.", "high"],
        chosen: ["You chose {col} as the key of this model: each value must appear once.", "high"],
        joined: ["{col} keeps the key of {from}: the model starts from that table and each join meets at most one row (on the key of the joined table), so there is one row per row of {from}.", "high"],
      };
      // a key kept from the table the model reads is already checked there: testing it again would run the same check twice.
      // An incremental model is the exception, because a bad merge can add duplicates the input does not have.
      const covered = (info) => (info.why === "inherited" || info.why === "joined") && m.materialization !== "incremental";
      k.forEach((info, col) => {
        if (covered(info)) return;
        const [reason, confidence] = WHY[info.why];
        const vars = { col, from: info.from || "", entity: info.entity || "" };
        if (!ex.has(col, "unique")) add(m, col, "unique", {}, reason, vars, { confidence });
        if (!ex.has(col, "not_null")) add(m, col, "not_null", {}, info.why === "existing" ? reason : "A primary key must never be empty.", vars, { confidence });
      });
    });

    /* 2. foreign keys and the values a CASE expects, on the models and on the source tables */
    const keyOwners = new Map(); // key column name -> [{ name, rel, col, isSource }]
    keys.forEach((k, name) => k.forEach((_, col) => {
      const n = lc(col), S = name.startsWith("source:") ? srcByRel.get(lc(name)) : null;
      if (!S && !result.modelMap.has(name)) return;
      if (!keyOwners.has(n)) keyOwners.set(n, []);
      keyOwners.get(n).push(S ? { name: S.name, rel: S.rel, col, isSource: true, src: S.src } : { name, rel: "model:" + name, col, isSource: false });
    }));
    const toRel = (to) => { const t2 = String(to || "").trim(), r = t2.match(/^ref\(\s*['"](.*?)['"]\s*\)$/), so = t2.match(/^source\(\s*['"](.*?)['"]\s*,\s*['"](.*?)['"]\s*\)$/); return lc(r ? "model:" + r[1] : so ? `source:${so[1]}.${so[2]}` : t2); };
    const relOf = new Map(); // "rel.col" -> rel of the target of its relationships test (existing or proposed)
    models.forEach((m) => m.columns.forEach((c) => (c.tests || []).forEach((t) => { if (base(t.name) === "relationships" && t.args && t.args.to) relOf.set(lc("model:" + m.name + "." + c.name), toRel(t.args.to)); })));
    srcs.forEach((S) => S.columns.forEach((c) => (c.tests || []).forEach((t) => { if (base(t.name) === "relationships" && t.args && t.args.to) relOf.set(lc(S.rel + "." + c.name), toRel(t.args.to)); })));
    const ownerKeys = (rel) => keyFor(rel) || new Map();
    const relTo = (x) => (x.isSource ? `source('${x.src.source}', '${x.src.table}')` : `ref('${x.name}')`);
    // the owners of the key a foreign key column points to
    const candidatesFor = (n, selfRel) => {
      let cands = (keyOwners.get(n) || []).filter((x) => lc(x.rel) !== lc(selfRel));
      const ent = keyEntity(n);
      if (!cands.length && ent && ent !== n) keyOwners.forEach((list, kc) => { if (kc === "id") list.forEach((x) => { const e2 = entityOf(x.isSource ? x.src.table : x.name); if ((singular(e2) === ent || singular(e2.split("_").pop()) === ent) && lc(x.rel) !== lc(selfRel)) cands.push(x); }); });
      return cands.filter((x) => { if (x.isSource) return true; const t2 = result.modelMap.get(x.name); return t2 && t2.materialization !== "ephemeral"; });
    };
    // a plain copy of a column already checked against a key of the same name only repeats that test
    const copyOf = (c, best) => {
      const d = (c.deps || []).length === 1 && ["direct", "rename", "cast"].includes(c.kind) ? c.deps[0] : null;
      const prev = d ? relOf.get(lc(d.rel + "." + d.col)) : null;
      if (!prev) return null;
      const same = prev === lc(best.rel) || [...ownerKeys(prev).keys()].some((x) => lc(x) === lc(best.col));
      return same ? prev : null;
    };
    const valuesFor = new Map(); // "rel.col" of an input column -> { relId, col, values, closed, by }
    // source tables first: a foreign key between two tables of the warehouse is tested where it starts
    srcs.forEach((S) => {
      const ex = existing(S), k = keys.get(S.rel) || new Map();
      S.columns.forEach((c) => {
        const n = lc(c.name);
        if (!isKeyName(n) || k.has(c.name) || ex.has(c.name, "relationships")) return;
        const cands = candidatesFor(n, S.rel).filter((x) => x.isSource);
        if (!cands.length) return;
        const best = cands.sort((a2, b2) => (b2.src.source === S.src.source ? 1 : 0) - (a2.src.source === S.src.source ? 1 : 0))[0];
        relOf.set(lc(S.rel + "." + c.name), lc(best.rel));
        add(S, c.name, "relationships", { to: relTo(best), field: best.col }, "{col} looks like a foreign key to {to}.{field}, the key of that table: every value should exist there.", { col: c.name, to: best.name, field: best.col }, { confidence: "medium" });
      });
    });
    ordered.forEach((m) => {
      if (m.materialization === "ephemeral") return;
      const ex = existing(m), k = keys.get(m.name) || new Map(), up = upstreamSet(m.name), upS = upSources(m.name), self = "model:" + m.name;
      m.columns.filter((c) => !c.notProduced).forEach((c) => {
        const n = lc(c.name);
        if (isKeyName(n) && !k.has(c.name) && !ex.has(c.name, "relationships")) {
          const cands = candidatesFor(n, self);
          if (cands.length) {
            const upOf = (x) => (x.isSource ? upS.has(lc(x.rel)) : up.has(x.name));
            const below = (x) => !x.isSource && upstreamSet(x.name).has(m.name); // the target is built from this model: a test there would point downstream
            const score = (x) => (upOf(x) ? 8 : 0) - (below(x) ? 6 : 0) + (!x.isSource && result.modelMap.get(x.name).layer === m.layer ? 4 : 0) + (!x.isSource && /^dim_/.test(x.name) ? 2 : 0) + (x.isSource ? 0 : 1) - (x.isSource ? 0 : result.modelMap.get(x.name).depth / 100);
            const best = cands.sort((a2, b2) => score(b2) - score(a2))[0];
            const prev = copyOf(c, best);
            relOf.set(lc(self + "." + c.name), prev || lc(best.rel)); // a copy is checked through the column it copies
            if (!prev) add(m, c.name, "relationships", { to: relTo(best), field: best.col }, upOf(best) ? "{col} looks like a foreign key to {to}.{field}, the key of a model this one reads: every value should exist there." : "{col} looks like a foreign key to {to}.{field}, the key of that model: every value should exist there.", { col: c.name, to: best.name, field: best.col }, { confidence: upOf(best) ? "high" : "medium" });
          }
        }
        // a CASE that turns the values of an input column into something else lists the values it expects
        const map = caseMapping(c);
        if (map) { // the values come from further up when the column is only copied: test them where they start
          for (let guard = 0; guard < 20 && map.relId.startsWith("model:"); guard++) {
            const up2 = result.modelMap.get(map.relId.slice(6)), uc = up2 && up2.columns.find((x) => lc(x.name) === lc(map.col));
            if (!uc || !["direct", "rename"].includes(uc.kind) || (uc.deps || []).length !== 1 || !/^(model|source):/.test(uc.deps[0].rel)) break;
            if (uc.deps[0].rel.startsWith("source:") && !srcByRel.has(lc(uc.deps[0].rel))) break;
            if (uc.deps[0].rel.startsWith("model:") && (result.modelMap.get(uc.deps[0].rel.slice(6)) || {}).materialization === "ephemeral") break;
            map.relId = uc.deps[0].rel; map.col = uc.deps[0].col;
          }
        }
        if (map) {
          const id = lc(map.relId + "." + map.col);
          if (!valuesFor.has(id)) valuesFor.set(id, { relId: map.relId, col: map.col, values: [], closed: true, by: [] });
          const v = valuesFor.get(id);
          map.values.forEach((x) => { if (!v.values.includes(x)) v.values.push(x); });
          v.closed = v.closed && !map.hasElse; v.by.push(m.name);
        }
      });
    });
    valuesFor.forEach((v) => {
      let target, cols2;
      if (v.relId.startsWith("source:")) { target = srcByRel.get(lc(v.relId)); if (!target) return; cols2 = target.columns; }
      else { const t2 = result.modelMap.get(v.relId.slice(6)); if (!t2 || t2.kind !== "model" || t2.materialization === "ephemeral") return; target = t2; cols2 = t2.columns.filter((x) => !x.notProduced); }
      const c = cols2.find((x) => lc(x.name) === lc(v.col)); if (!c) return;
      if (existing(target).has(c.name, "accepted_values") || v.values.length < 2 || v.values.length > 25) return;
      add(target, c.name, "accepted_values", { values: v.values }, v.closed ? "{by} turns {col} into something else with a CASE that only knows {values}: another value would come out empty." : "{by} handles {values} of {col} in a CASE and puts the rest in its ELSE: check that no other value is expected.", { col: c.name, by: [...new Set(v.by)].join(", "), values: v.values.map((x) => `'${x}'`).join(", ") }, { confidence: v.closed ? "high" : "medium", selected: v.closed });
    });

    /* 3. column types: a dbt contract on the final models, or one test per column with dbt_expectations. The person chooses. */
    const typeOf = (c) => c.catalogType || c.declaredType || "";
    models.filter((m) => m.isFinal && ["table", "view", "incremental"].includes(m.materialization)).forEach((m) => {
      const cols = m.columns.filter((c) => !c.notProduced);
      if (!cols.length) return;
      if (!m.contract && m.columns.some((c) => c.notProduced)) typesUnknown.push({ model: m.name, columns: m.columns.filter((c) => c.notProduced).map((c) => c.name), notProduced: true }); // a contract needs the YAML and the SQL to list the same columns
      else if (!m.contract) {
        const missing = cols.filter((c) => !typeOf(c));
        if (!missing.length) add(m, null, "contract", { columns: cols.map((c) => ({ name: c.name, type: typeOf(c), declared: !!c.declaredType })) }, "Final model: a contract makes dbt check the type of its {n} columns at every build, and stop the build if one changes.", { n: cols.length }, { group: "contract" });
        else typesUnknown.push({ model: m.name, columns: missing.map((c) => c.name) });
      }
      const ex = existing(m);
      cols.forEach((c) => { const ty = typeOf(c); if (ty && !ex.has(c.name, "expect_column_values_to_be_of_type")) add(m, c.name, "dbt_expectations.expect_column_values_to_be_of_type", { column_type: ty }, "{col} is {type} in the warehouse: the test fails if the type changes.", { col: c.name, type: ty }, { group: "typetests", needs: "dbt_expectations" }); });
    });

    const eligible = models.filter((m) => m.materialization !== "ephemeral");
    const cols = eligible.reduce((a, m) => a + m.columns.filter((c) => !c.notProduced).length, 0);
    const colsUntested = eligible.reduce((a, m) => a + m.columns.filter((c) => !c.notProduced && !(c.tests || []).length).length, 0);
    const srcTests = (S) => S.tests.length + S.columns.reduce((a2, c) => a2 + c.tests.length, 0);
    return {
      proposals, skipped, keyless, sourcesKeyless, keysInfo, hasUtils, hasExpect, typesUnknown,
      summary: { models: models.length, eligible: eligible.length, modelsWithoutTests: models.filter((m) => modelTestCount(m) === 0).map((m) => m.name), columns: cols, columnsWithoutTests: colsUntested,
        sources: srcs.length, sourcesWithoutTests: srcs.filter((S) => !srcTests(S)).map((S) => S.name), sourceColumns: srcs.reduce((a2, S) => a2 + S.columns.length, 0), sourceColumnsWithoutTests: srcs.reduce((a2, S) => a2 + S.columns.filter((c) => !c.tests.length).length, 0) },
      t,
    };
  }

  /* ----------------------------------------------------------- YAML text */
  const PLAINS = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const scalar = (v) => (typeof v === "number" || typeof v === "boolean" ? String(v) : PLAINS.test(String(v)) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(String(v)) ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  const quoted = (v) => (typeof v === "string" ? `'${v.replace(/'/g, "''")}'` : String(v));
  const sp = (n) => " ".repeat(n);
  let nested = false; // dbt 1.10+: the arguments of a generic test go under arguments:
  function testLines(p, ind, withReason, t) { // one item of a tests: list, at indent ind
    const out = [];
    if (withReason) out.push(sp(ind) + "# " + t(p.reason, p.vars).replace(/\s+/g, " "));
    const keys = Object.keys(p.args || {});
    if (!keys.length) { out.push(sp(ind) + "- " + p.test); return out; }
    out.push(sp(ind) + "- " + p.test + ":");
    const at = nested ? ind + 6 : ind + 4;
    if (nested) out.push(sp(ind + 4) + "arguments:");
    keys.forEach((k) => {
      const v = p.args[k];
      if (Array.isArray(v)) out.push(sp(at) + k + ": [" + v.map(p.test === "accepted_values" ? quoted : scalar).join(", ") + "]");
      else out.push(sp(at) + k + ": " + (k === "to" ? v : scalar(v)));
    });
    return out;
  }
  const gkey = (p) => (p.isSource ? "source:" + p.model : p.model);
  const group = (list) => { // model (or source:src.table) -> { model: [p], cols: Map(col -> [p]), contract: p, types: Map(col -> data_type to write) }
    const g = new Map();
    list.forEach((p) => {
      const id = gkey(p);
      if (!g.has(id)) { const sp2 = p.isSource ? String(p.rel || "").replace(/^source:/, "") : ""; const dot = sp2.indexOf("."); g.set(id, { model: [], cols: new Map(), contract: null, types: new Map(), isSource: !!p.isSource, label: p.model, src: p.isSource ? sp2.slice(0, dot) : "", table: p.isSource ? sp2.slice(dot + 1) : "" }); }
      const e = g.get(id), col = (n) => { if (!e.cols.has(n)) e.cols.set(n, []); return e.cols.get(n); };
      if (p.test === "contract") { e.contract = p; p.args.columns.forEach((c) => { col(c.name); if (!c.declared) e.types.set(c.name, c.type); }); }
      else if (!p.column) e.model.push(p);
      else col(p.column).push(p);
    });
    return g;
  };
  const contractLines = (p, ind, withReason, t) => (withReason ? [sp(ind) + "# " + t(p.reason, p.vars).replace(/\s+/g, " ")] : []).concat([sp(ind) + "config:", sp(ind + 2) + "contract:", sp(ind + 4) + "enforced: true"]);
  const typeLine = (ind, ty) => sp(ind) + "data_type: " + scalar(ty);
  function entryLines(e, name, at, key, t, withReason) { // one "- name:" item (a model, or a table of a source) and its tests, its dash at indent at
    const out = [sp(at) + "- name: " + scalar(name)], ki = at + 2;
    if (e.contract) out.push(...contractLines(e.contract, ki, withReason, t));
    if (e.model.length) { out.push(sp(ki) + key + ":"); e.model.forEach((p) => out.push(...testLines(p, ki + 2, withReason, t))); }
    if (e.cols.size) {
      out.push(sp(ki) + "columns:");
      e.cols.forEach((ps, col) => {
        out.push(sp(ki + 2) + "- name: " + scalar(col));
        if (e.types.has(col)) out.push(typeLine(ki + 4, e.types.get(col)));
        if (ps.length) { out.push(sp(ki + 4) + key + ":"); ps.forEach((p) => out.push(...testLines(p, ki + 6, withReason, t))); }
      });
    }
    return out;
  }
  function newFile(groups, key, t, withReason) {
    const out = ["version: 2", ""], mods = [...groups].filter(([, e]) => !e.isSource), srcs = [...groups].filter(([, e]) => e.isSource);
    if (mods.length) { out.push("models:"); mods.forEach(([name, e]) => out.push(...entryLines(e, name, 2, key, t, withReason))); }
    if (srcs.length) {
      if (mods.length) out.push("");
      out.push("sources:");
      const bySrc = new Map(); srcs.forEach(([, e]) => { if (!bySrc.has(e.src)) bySrc.set(e.src, []); bySrc.get(e.src).push(e); });
      bySrc.forEach((list, src) => { out.push("  - name: " + scalar(src), "    tables:"); list.forEach((e) => out.push(...entryLines(e, e.table, 6, key, t, withReason))); });
    }
    return out.join("\n") + "\n";
  }

  /* add lines to an existing YAML file without touching what is there. Returns null when the layout is not recognised. */
  function mergeInto(text, groups, key, t, withReason) {
    const eol = /\r\n/.test(text) ? "\r\n" : "\n";
    let L = String(text).split(/\r?\n/).map((s) => ({ s, add: false, del: false }));
    const ind = (s) => s.match(/^ */)[0].length;
    const content = (i) => !L[i].del && /\S/.test(L[i].s) && !/^\s*#/.test(L[i].s);
    const unq = (v) => String(v).trim().replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
    const lastContent = (a, b) => { for (let i = b - 1; i >= a; i--) if (content(i)) return i; return a; };
    const blockEnd = (start, keyInd, allowSameDash) => { // first line after start that closes the block of the key at keyInd
      for (let i = start + 1; i < L.length; i++) { if (!content(i)) continue; const n = ind(L[i].s); if (n < keyInd || (n === keyInd && !(allowSameDash && /^\s*-(\s|$)/.test(L[i].s)))) return i; }
      return L.length;
    };
    const findKey = (a, b, kInd, names) => { for (let i = a; i < b; i++) { if (!content(i)) continue; const m = L[i].s.match(/^( *)(?:- +)?([A-Za-z_]+)\s*:\s*(.*)$/); if (!m) continue; const at = L[i].s.indexOf(m[2]); if (at === kInd && names.includes(m[2])) return { i, name: m[2], rest: m[3].replace(/\s+#.*$/, "").trim() }; } return null; };
    const items = (a, b) => { // list items "- name: x" directly in [a, b): their dash indent is the smallest one
      const out = []; let dash = -1;
      for (let i = a; i < b; i++) { if (!content(i)) continue; const m = L[i].s.match(/^( *)- +name\s*:\s*(.+)$/); if (m && (dash < 0 || m[1].length <= dash)) { if (dash < 0 || m[1].length < dash) { dash = m[1].length; out.length = 0; } out.push({ i, name: unq(m[2]), dash, kInd: L[i].s.indexOf("name") }); } }
      out.forEach((x, j) => { x.end = j + 1 < out.length ? out[j + 1].i : b; x.end = blockEnd(x.i, x.dash + 1, false) < x.end ? blockEnd(x.i, x.dash + 1, false) : x.end; });
      return out;
    };
    const insert = (at, lines) => { L.splice(at, 0, ...lines.map((s) => ({ s, add: true, del: false }))); };
    const splitFlow = (s) => { const out = []; let d = 0, q = "", cur = ""; for (const ch of s) { if (q) { cur += ch; if (ch === q) q = ""; continue; } if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; } if (ch === "[" || ch === "{") d++; if (ch === "]" || ch === "}") d--; if (ch === "," && d === 0) { out.push(cur.trim()); cur = ""; continue; } cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; };
    // add tests to the item whose keys start at kInd, between a and b
    const addTests = (a, b, kInd, ps) => {
      const k = findKey(a, b, kInd, ["data_tests", "tests"]);
      const body = (n) => [].concat(...ps.map((p) => testLines(p, n, withReason, t)));
      if (!k) { insert(lastContent(a, b) + 1, [sp(kInd) + key + ":"].concat(body(kInd + 2))); return true; }
      if (k.rest === "" ) {
        const end = blockEnd(k.i, kInd, true);
        let dash = kInd + 2; for (let i = k.i + 1; i < end; i++) if (content(i)) { dash = ind(L[i].s); break; }
        insert(lastContent(k.i, end) + 1, body(dash)); return true;
      }
      const fm = k.rest.match(/^\[(.*)\]$/);
      if (!fm) return false; // a layout we do not rewrite
      const old = fm[1].trim() ? splitFlow(fm[1]) : [];
      L[k.i].del = true;
      const note = (L[k.i].s.match(/\]\s*(#.*)$/) || [])[1]; // a comment written after the list stays on the line
      insert(k.i + 1, [sp(kInd) + k.name + ":" + (note ? "  " + note : "")].concat(old.map((x) => sp(kInd + 2) + "- " + x), body(kInd + 2)));
      return true;
    };
    const failed = [];
    // the item of a model under models:, or of a table under sources: > tables: (searched again each time: lines move)
    const locate = (name, e) => {
      const top = L.findIndex((x, i) => content(i) && (e.isSource ? /^sources\s*:\s*(#.*)?$/ : /^models\s*:\s*(#.*)?$/).test(x.s));
      if (top < 0) return null;
      const list = items(top + 1, blockEnd(top, 0, true));
      if (!e.isSource) return list.find((x) => lc(x.name) === lc(name)) || null;
      const si = list.find((x) => lc(x.name) === lc(e.src)); if (!si) return null;
      const tk = findKey(si.i, si.end, si.kInd, ["tables"]); if (!tk || tk.rest !== "") return null;
      return items(tk.i + 1, blockEnd(tk.i, si.kInd, true)).find((x) => lc(x.name) === lc(e.table)) || null;
    };
    for (const [name, e] of groups) {
      const it = locate(name, e);
      if (!it) { failed.push(name); continue; }
      let ok = true;
      const snapshot = L.map((x) => Object.assign({}, x));
      const newCol = (dash, col, ps) => [sp(dash) + "- name: " + scalar(col)].concat(e.types.has(col) ? [typeLine(dash + 2, e.types.get(col))] : [], ps.length ? [sp(dash + 2) + key + ":"] : [], ...ps.map((p) => testLines(p, dash + 4, withReason, t)));
      if (e.contract) { // config: contract: enforced: true, inside the config the model may already have
        const cf = findKey(it.i, it.end, it.kInd, ["config"]);
        if (!cf) insert(lastContent(it.i, it.end) + 1, contractLines(e.contract, it.kInd, withReason, t));
        else if (cf.rest !== "") ok = false;
        else {
          const cEnd = blockEnd(cf.i, it.kInd, false);
          let ci = it.kInd + 2; for (let i = cf.i + 1; i < cEnd; i++) if (content(i)) { ci = ind(L[i].s); break; }
          if (findKey(cf.i + 1, cEnd, ci, ["contract"])) ok = false;
          else insert(lastContent(cf.i, cEnd) + 1, [sp(ci) + "contract:", sp(ci + 2) + "enforced: true"]);
        }
      }
      const it1 = ok && locate(name, e);
      if (ok && e.model.length) ok = addTests(it1.i, it1.end, it1.kInd, e.model) && ok;
      for (const [col, ps] of e.cols) {
        if (!ok) break;
        const it2 = locate(name, e);
        const ck = findKey(it2.i, it2.end, it2.kInd, ["columns"]);
        if (!ck) { insert(lastContent(it2.i, it2.end) + 1, [sp(it2.kInd) + "columns:"].concat(newCol(it2.kInd + 2, col, ps))); continue; }
        if (ck.rest !== "") { ok = false; break; }
        const cEnd = blockEnd(ck.i, it2.kInd, true);
        const citems = items(ck.i + 1, cEnd);
        const ci = citems.find((x) => lc(x.name) === lc(col));
        if (ci) {
          if (ps.length) ok = addTests(ci.i, ci.end, ci.kInd, ps) && ok;
          const ci2 = items(ck.i + 1, blockEnd(ck.i, it2.kInd, true)).find((x) => lc(x.name) === lc(col));
          if (ok && e.types.has(col) && !findKey(ci2.i, ci2.end, ci2.kInd, ["data_type"])) insert(ci2.i + 1, [typeLine(ci2.kInd, e.types.get(col))]);
          continue;
        }
        const dash = citems.length ? citems[0].dash : it2.kInd + 2;
        insert(lastContent(ck.i, cEnd) + 1, newCol(dash, col, ps));
      }
      if (!ok) { L = snapshot; failed.push(name); }
    }
    return { text: L.filter((x) => !x.del).map((x) => x.s).join(eol), lines: L, failed };
  }

  /* check a rewritten file with the YAML reader: every old test is still there, every new one was added */
  function verify(oldText, newText, groups, yaml) {
    if (!yaml) return true;
    const a = yaml.parse(oldText), b = yaml.parse(newText);
    if (!a || !b) return false;
    const tests = (o) => [].concat(o.data_tests || [], o.tests || []).map((x) => (typeof x === "string" ? x : Object.keys(x || {})[0]));
    const entries = (y) => { // models by name, source tables as source:src.table
      const out = new Map();
      (Array.isArray(y.models) ? y.models : []).forEach((m) => { if (m && m.name) out.set(lc(m.name), m); });
      (Array.isArray(y.sources) ? y.sources : []).forEach((so) => { if (so && so.name && Array.isArray(so.tables)) so.tables.forEach((tb) => { if (tb && tb.name) out.set(lc("source:" + so.name + "." + tb.name), tb); }); });
      return out;
    };
    const ea = entries(a), eb = entries(b), find = (y, n) => (y === b ? eb : ea).get(lc(n));
    for (const [id, m] of ea) {
      const nm = find(b, id); if (!nm) return false;
      const keep = (x, y) => tests(x).every((tn) => tests(y).includes(tn));
      if (!keep(m, nm)) return false;
      for (const c of m.columns || []) { const nc = (nm.columns || []).find((x) => x && lc(x.name) === lc(c.name)); if (!nc || !keep(c, nc)) return false; }
      const noContract = (c) => { const x = Object.assign({}, c || {}); delete x.contract; return JSON.stringify(x); };
      if (JSON.stringify(m.description) !== JSON.stringify(nm.description) || noContract(m.config) !== noContract(nm.config)) return false;
    }
    for (const [name, e] of groups) {
      const nm = find(b, e.isSource ? `source:${e.src}.${e.table}` : name); if (!nm) return false;
      if (!e.model.every((p) => tests(nm).includes(p.test))) return false;
      if (e.contract && !(nm.config && nm.config.contract && nm.config.contract.enforced === true)) return false;
      for (const [col, ps] of e.cols) { const nc = (nm.columns || []).find((x) => x && lc(x.name) === lc(col)); if (!nc || !ps.every((p) => tests(nc).includes(p.test)) || (e.types.has(col) && !nc.data_type)) return false; }
    }
    return true;
  }

  /* the files to download for the chosen tests */
  function build(result, chosen, opts) {
    opts = opts || {};
    const t = I().t, withReason = opts.comments !== false;
    const known = String((result.precision && result.precision.version) || (result.project && result.project.dbtRequire) || "").match(/(\d+)\.(\d+)/);
    const key = (result.project && result.project.testKey) || (!known || dbtAtLeast(result, 1, 8) ? "data_tests" : "tests");
    const texts = result.ymlTexts || new Map();
    nested = dbtAtLeast(result, 1, 10) || [...texts.values()].some((x) => /^\s*arguments\s*:/m.test(x));
    const yaml = root.DbtDoc && root.DbtDoc.yaml;
    const fresh = [], byFile = new Map(), snippets = [];
    const order = new Map(result.models.map((m, i) => [m.name, i])), sorder = new Map((result.sources || []).map((x, i) => [x.id, 100000 + i]));
    const pos = (p) => (p.isSource ? sorder.get(p.rel) || 0 : order.get(p.model) || 0);
    chosen = chosen.slice().sort((a, b) => (pos(a) - pos(b)) || (a.column ? 1 : 0) - (b.column ? 1 : 0));
    chosen.forEach((p) => {
      const m = p.isSource ? result.sourceMap.get(p.rel) : result.modelMap.get(p.model); const f = m && (p.isSource ? m.file : m.ymlFile);
      if (!f) fresh.push(p);
      else { if (!byFile.has(f)) byFile.set(f, []); byFile.get(f).push(p); }
    });
    const files = [];
    if (fresh.length) files.push({ path: opts.newPath || "models/_generated_tests.yml", text: newFile(group(fresh), key, t, withReason), isNew: true, models: [...group(fresh).keys()] });
    byFile.forEach((ps, path) => {
      const g = group(ps), txt = texts.get(path);
      let merged = null;
      if (txt != null) { try { merged = mergeInto(txt, g, key, t, withReason); } catch (e) { merged = null; } }
      if (merged && merged.failed.length < g.size) {
        const okGroups = new Map([...g].filter(([n]) => !merged.failed.includes(n)));
        let good = false; try { good = verify(txt, merged.text, okGroups, yaml); } catch (e) { good = false; }
        if (good) files.push({ path, text: merged.text, lines: merged.lines, isNew: false, models: [...okGroups.keys()] });
        else merged.failed = [...g.keys()];
      }
      const failed = merged ? merged.failed : [...g.keys()];
      failed.forEach((n) => snippets.push({ path, model: g.get(n).label, isSource: g.get(n).isSource, text: newFile(new Map([[n, g.get(n)]]), key, t, withReason).split("\n").slice(3).join("\n"), why: txt == null ? "notext" : "layout" }));
    });
    return { files, snippets, key, nested };
  }
  /* the dbt version the project runs: the one that wrote the manifest, else the lowest one dbt_project.yml accepts */
  function dbtAtLeast(result, major, minor) {
    const v = String((result.precision && result.precision.version) || "");
    let m = v.match(/^(\d+)\.(\d+)/);
    if (!m) { const req = String((result.project && result.project.dbtRequire) || ""); m = req.match(/>=?\s*(\d+)\.(\d+)/); }
    return !!m && (+m[1] > major || (+m[1] === major && +m[2] >= minor));
  }

  const api = { suggest, build, mergeInto, newFile, entityOf, singular, caseMapping };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.testgen = api;
})(typeof window !== "undefined" ? window : globalThis);
