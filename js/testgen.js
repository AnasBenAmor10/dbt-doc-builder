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
  const PREFIX = /^(stg|staging|base|int|intermediate|fct|fact|dim|mart|marts|rpt|report|agg|obt|snp|snap)_+/;
  function entityOf(model) { // stg_shop__orders -> orders ; fct_orders -> orders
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
  const isKeyName = (c) => /(^id$|_id$|_key$|_sk$|_pk$)/.test(lc(c));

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
    if (d.length !== 1 || !d[0].rel.startsWith("model:")) return null; // the column of a source: sources are not tested here yet
    return { rel: d[0].rel.slice(6), col: d[0].col, values, hasElse };
  }
  const isSurrogate = (expr) => /\b(generate_surrogate_key|surrogate_key)\s*\(/i.test(String(expr || ""));

  /* ---------------------------------------------------------- the rules */
  function suggest(result) {
    const t = I().t;
    const models = result.models.filter((m) => m.kind === "model");
    const hasUtils = (result.project.packages || []).some((p) => /dbt_utils|dbt-utils/i.test(p)) || result.models.some((m) => /\bdbt_utils\./.test(m.sql || ""));
    const hasExpect = (result.project.packages || []).some((p) => /dbt_expectations|dbt-expectations/i.test(p));
    const keys = new Map(); // model -> Map(col -> how the key was found)
    const proposals = [], skipped = [], keyless = [], typesUnknown = [];
    let seq = 0;
    const add = (m, column, test, args, reason, vars, opts) => {
      opts = opts || {};
      const has = opts.needs === "dbt_utils" ? hasUtils : opts.needs === "dbt_expectations" ? hasExpect : true;
      proposals.push({ id: "t" + (++seq), model: m.name, column, test, args: args || {}, reason, vars: vars || {}, confidence: opts.confidence || "high", needs: opts.needs || "", group: opts.group || "tests", selected: opts.selected !== false && has });
    };
    const upstreamSet = (name) => { const seen = new Set(), st = [name]; while (st.length) { const m = result.modelMap.get(st.pop()); if (!m) continue; m.upstream.forEach((u) => { if (!seen.has(u)) { seen.add(u); st.push(u); } }); } return seen; };
    const uniqueTested = (rel, col) => {
      if (rel.startsWith("source:")) { const s = result.sourceMap.get(rel); const c = s && s.columns.find((x) => lc(x.name) === lc(col)); return !!(c && (c.tests || []).some((x) => base(x.name) === "unique")); }
      const name = rel.replace(/^model:/, ""), k = keys.get(name);
      return !!(k && [...k.keys()].some((x) => lc(x) === lc(col)));
    };
    const ordered = models.slice().sort((a, b) => a.depth - b.depth);

    /* 1. primary keys, model by model from the sources to the final models (a key can be inherited) */
    ordered.forEach((m) => {
      const ex = existing(m), cols = m.columns.filter((c) => !c.notProduced), k = new Map();
      const byName = (n) => cols.find((c) => lc(c.name) === lc(n));
      cols.forEach((c) => { if (ex.has(c.name, "unique")) k.set(c.name, { why: "existing" }); });
      if (m.materialization === "ephemeral") { keys.set(m.name, k); skipped.push({ model: m.name, why: "ephemeral" }); return; }
      const grouped = /\bgroup\s+by\b/i.test(m.compiledSql || m.sql || "");
      // the key declared for incremental updates
      const uk = m.uniqueKey; const ukList = Array.isArray(uk) ? uk : uk ? String(uk).replace(/^\[|\]$/g, "").split(",").map((x) => x.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean) : [];
      if (ukList.length === 1 && byName(ukList[0])) k.set(byName(ukList[0]).name, { why: "unique_key" });
      // a surrogate key built by dbt_utils
      cols.forEach((c) => { if (isSurrogate(c.expr) && !k.has(c.name)) k.set(c.name, { why: "surrogate" }); });
      // the key of the only table the model reads, kept as it is
      const inputs = m.upstream.length + (m.upstreamSources || []).length;
      if (inputs === 1 && !(m.joins || []).length && !grouped && !cols.some((c) => c.kind === "union")) {
        cols.forEach((c) => {
          if (k.has(c.name) || !["direct", "rename", "cast"].includes(c.kind) || (c.deps || []).length !== 1) return;
          const d = c.deps[0];
          if (uniqueTested(d.rel, d.col)) k.set(c.name, { why: "inherited", from: `${d.rel.replace(/^(model|source):/, "")}.${d.col}` });
        });
      }
      // the column named after the model (orders -> order_id)
      if (!k.size) {
        const ent = entityOf(m.name), sg = singular(ent), last = singular(ent.split("_").pop());
        const cands = [`${sg}_id`, `${ent}_id`, `${sg}_key`, `${sg}_sk`, `${sg}_pk`, "id", `${last}_id`];
        const hit = cands.map(byName).find(Boolean);
        if (hit && !(grouped && hit.kind !== "direct" && hit.kind !== "rename")) k.set(hit.name, { why: lc(hit.name) === "id" ? "id" : "name", entity: ent });
      }
      // a query grouped by one column has one row per value of that column
      if (!k.size && grouped) {
        const plain = cols.filter((c) => c.kind !== "aggregation"), agg = cols.filter((c) => c.kind === "aggregation");
        if (agg.length && plain.length === 1) k.set(plain[0].name, { why: "grain" });
        else if (agg.length && plain.length >= 2 && plain.length <= 4 && !ex.model.has("unique_combination_of_columns"))
          add(m, null, "dbt_utils.unique_combination_of_columns", { combination_of_columns: plain.map((c) => c.name) }, "The query groups by {cols}: there should be one row per combination of these columns.", { cols: plain.map((c) => c.name).join(", ") }, { needs: "dbt_utils", confidence: "medium" });
      }
      if (ukList.length > 1 && !ex.model.has("unique_combination_of_columns") && ukList.every(byName))
        add(m, null, "dbt_utils.unique_combination_of_columns", { combination_of_columns: ukList.map((x) => byName(x).name) }, "The incremental unique_key is {cols}: there should be one row per combination of these columns.", { cols: ukList.join(", ") }, { needs: "dbt_utils" });
      keys.set(m.name, k);
      if (!k.size && !proposals.some((p) => p.model === m.name && p.test.endsWith("unique_combination_of_columns"))) keyless.push(m.name);
      const WHY = {
        unique_key: ["{col} is the unique_key of this incremental model: each value must appear once.", "high"],
        surrogate: ["{col} is a surrogate key built with generate_surrogate_key: it identifies one row.", "high"],
        inherited: ["{col} keeps the key of {from}, which is tested unique, and the model reads only that table without join or GROUP BY.", "high"],
        name: ["{col} is named after the model ({entity}): it is probably its primary key.", "medium"],
        id: ["{col} is the usual name of a primary key: it probably identifies one row.", "medium"],
        grain: ["The query groups by {col}: there is one row per value.", "high"],
        existing: ["{col} is already tested unique: a key should also never be empty.", "high"],
      };
      k.forEach((info, col) => {
        const [reason, confidence] = WHY[info.why];
        const vars = { col, from: info.from || "", entity: info.entity || "" };
        if (!ex.has(col, "unique")) add(m, col, "unique", {}, reason, vars, { confidence });
        if (!ex.has(col, "not_null")) add(m, col, "not_null", {}, info.why === "existing" ? reason : "A primary key must never be empty.", vars, { confidence });
      });
    });

    /* 2. foreign keys and the values a CASE expects */
    const keyOwners = new Map(); // key column name -> [model]
    keys.forEach((k, name) => k.forEach((_, col) => { const n = lc(col); if (!keyOwners.has(n)) keyOwners.set(n, []); keyOwners.get(n).push({ model: name, col }); }));
    const relOf = new Map(); // "model.col" -> target model of its relationships test (existing or proposed)
    models.forEach((m) => m.columns.forEach((c) => (c.tests || []).forEach((t) => { if (base(t.name) === "relationships" && t.args && t.args.to) relOf.set(lc(m.name + "." + c.name), lc(String(t.args.to).replace(/^ref\(\s*['"](.*)['"]\s*\)$/, "$1"))); })));
    const valuesFor = new Map(); // "model.col" of an input column -> { m, col, values: Set, closed }
    ordered.forEach((m) => {
      if (m.materialization === "ephemeral") return;
      const ex = existing(m), k = keys.get(m.name) || new Map(), up = upstreamSet(m.name);
      m.columns.filter((c) => !c.notProduced).forEach((c) => {
        const n = lc(c.name);
        if (isKeyName(n) && !k.has(c.name) && !ex.has(c.name, "relationships")) {
          let cands = (keyOwners.get(n) || []).filter((x) => x.model !== m.name);
          const ent = n.replace(/_(id|key|sk|pk)$/, "");
          if (!cands.length && ent) keyOwners.forEach((list, kc) => { if (kc === "id") list.forEach((x) => { if (singular(entityOf(x.model)) === ent && x.model !== m.name) cands.push(x); }); });
          cands = cands.filter((x) => { const t2 = result.modelMap.get(x.model); return t2 && t2.materialization !== "ephemeral"; });
          if (cands.length) {
            const layerOf = (x) => result.modelMap.get(x.model).layer;
            const below = (x) => upstreamSet(x.model).has(m.name); // the target is built from this model: a test there would point downstream
            const score = (x) => (up.has(x.model) ? 8 : 0) - (below(x) ? 6 : 0) + (layerOf(x) === m.layer ? 4 : 0) + (/^dim_/.test(x.model) ? 2 : 0) - result.modelMap.get(x.model).depth / 100;
            const best = cands.sort((a, b) => score(b) - score(a))[0];
            // a plain copy of a column already checked against the same model would only repeat that test
            const d = (c.deps || []).length === 1 && ["direct", "rename"].includes(c.kind) ? c.deps[0] : null;
            const copied = d && d.rel.startsWith("model:") && relOf.get(lc(d.rel.slice(6) + "." + d.col)) === lc(best.model);
            if (!copied) {
              relOf.set(lc(m.name + "." + c.name), lc(best.model));
              add(m, c.name, "relationships", { to: `ref('${best.model}')`, field: best.col }, up.has(best.model) ? "{col} looks like a foreign key to {to}.{field}, the key of a model this one reads: every value should exist there." : "{col} looks like a foreign key to {to}.{field}, the key of that model: every value should exist there.", { col: c.name, to: best.model, field: best.col }, { confidence: up.has(best.model) ? "high" : "medium" });
            }
          }
        }
        // a CASE that turns the values of an input column into something else lists the values it expects
        const map = caseMapping(c);
        if (map) {
          const id = lc(map.rel + "." + map.col);
          if (!valuesFor.has(id)) valuesFor.set(id, { rel: map.rel, col: map.col, values: [], closed: true, by: [] });
          const v = valuesFor.get(id);
          map.values.forEach((x) => { if (!v.values.includes(x)) v.values.push(x); });
          v.closed = v.closed && !map.hasElse; v.by.push(m.name);
        }
      });
    });
    valuesFor.forEach((v) => {
      const t2 = result.modelMap.get(v.rel); if (!t2 || t2.kind !== "model" || t2.materialization === "ephemeral") return;
      const c = t2.columns.find((x) => lc(x.name) === lc(v.col)); if (!c || c.notProduced) return;
      if (existing(t2).has(c.name, "accepted_values") || v.values.length < 2 || v.values.length > 25) return;
      add(t2, c.name, "accepted_values", { values: v.values }, v.closed ? "{by} turns {col} into something else with a CASE that only knows {values}: another value would come out empty." : "{by} handles {values} of {col} in a CASE and puts the rest in its ELSE: check that no other value is expected.", { col: c.name, by: [...new Set(v.by)].join(", "), values: v.values.map((x) => `'${x}'`).join(", ") }, { confidence: v.closed ? "high" : "medium", selected: v.closed });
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
    return {
      proposals, skipped, keyless, hasUtils, hasExpect, typesUnknown,
      summary: { models: models.length, eligible: eligible.length, modelsWithoutTests: models.filter((m) => modelTestCount(m) === 0).map((m) => m.name), columns: cols, columnsWithoutTests: colsUntested },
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
  const group = (list) => { // model -> { model: [p], cols: Map(col -> [p]), contract: p, types: Map(col -> data_type to write) }
    const g = new Map();
    list.forEach((p) => {
      if (!g.has(p.model)) g.set(p.model, { model: [], cols: new Map(), contract: null, types: new Map() });
      const e = g.get(p.model), col = (n) => { if (!e.cols.has(n)) e.cols.set(n, []); return e.cols.get(n); };
      if (p.test === "contract") { e.contract = p; p.args.columns.forEach((c) => { col(c.name); if (!c.declared) e.types.set(c.name, c.type); }); }
      else if (!p.column) e.model.push(p);
      else col(p.column).push(p);
    });
    return g;
  };
  const contractLines = (p, ind, withReason, t) => (withReason ? [sp(ind) + "# " + t(p.reason, p.vars).replace(/\s+/g, " ")] : []).concat([sp(ind) + "config:", sp(ind + 2) + "contract:", sp(ind + 4) + "enforced: true"]);
  const typeLine = (ind, ty) => sp(ind) + "data_type: " + scalar(ty);
  function newFile(groups, key, t, withReason) {
    const out = ["version: 2", "", "models:"];
    groups.forEach((e, name) => {
      out.push("  - name: " + scalar(name));
      if (e.contract) out.push(...contractLines(e.contract, 4, withReason, t));
      if (e.model.length) { out.push("    " + key + ":"); e.model.forEach((p) => out.push(...testLines(p, 6, withReason, t))); }
      if (e.cols.size) {
        out.push("    columns:");
        e.cols.forEach((ps, col) => {
          out.push("      - name: " + scalar(col));
          if (e.types.has(col)) out.push(typeLine(8, e.types.get(col)));
          if (ps.length) { out.push("        " + key + ":"); ps.forEach((p) => out.push(...testLines(p, 10, withReason, t))); }
        });
      }
    });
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
    for (const [name, e] of groups) {
      // the models: block and the item of this model (searched again each time: lines move)
      const top = L.findIndex((x, i) => content(i) && /^models\s*:\s*(#.*)?$/.test(x.s));
      if (top < 0) { failed.push(name); continue; }
      const topEnd = blockEnd(top, 0, true);
      const it = items(top + 1, topEnd).find((x) => lc(x.name) === lc(name));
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
      const it1 = ok && items(top + 1, blockEnd(top, 0, true)).find((x) => lc(x.name) === lc(name));
      if (ok && e.model.length) ok = addTests(it1.i, it1.end, it1.kInd, e.model) && ok;
      for (const [col, ps] of e.cols) {
        if (!ok) break;
        const it2 = items(top + 1, blockEnd(top, 0, true)).find((x) => lc(x.name) === lc(name));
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
    if (!a || !b || !Array.isArray(b.models)) return false;
    const tests = (o) => [].concat(o.data_tests || [], o.tests || []).map((x) => (typeof x === "string" ? x : Object.keys(x || {})[0]));
    const find = (y, n) => (y.models || []).find((m) => m && lc(m.name) === lc(n));
    for (const m of a.models || []) {
      if (!m || !m.name) continue;
      const nm = find(b, m.name); if (!nm) return false;
      const keep = (x, y) => tests(x).every((tn) => tests(y).includes(tn));
      if (!keep(m, nm)) return false;
      for (const c of m.columns || []) { const nc = (nm.columns || []).find((x) => x && lc(x.name) === lc(c.name)); if (!nc || !keep(c, nc)) return false; }
      const noContract = (c) => { const x = Object.assign({}, c || {}); delete x.contract; return JSON.stringify(x); };
      if (JSON.stringify(m.description) !== JSON.stringify(nm.description) || noContract(m.config) !== noContract(nm.config)) return false;
    }
    for (const [name, e] of groups) {
      const nm = find(b, name); if (!nm) return false;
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
    const order = new Map(result.models.map((m, i) => [m.name, i]));
    chosen = chosen.slice().sort((a, b) => (order.get(a.model) - order.get(b.model)) || (a.column ? 1 : 0) - (b.column ? 1 : 0));
    chosen.forEach((p) => {
      const m = result.modelMap.get(p.model); const f = m && m.ymlFile;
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
      failed.forEach((n) => snippets.push({ path, model: n, text: newFile(new Map([[n, g.get(n)]]), key, t, withReason).split("\n").slice(3).join("\n"), why: txt == null ? "notext" : "layout" }));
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
