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
  function caseLiterals(expr) { // case when ... then 'a' ... else 'b' end -> ["a","b"] (null when a branch is not a literal)
    const e = String(expr || "").trim();
    if (!/^case\b[\s\S]*\bend$/i.test(e)) return null;
    if ((e.match(/\bcase\b/gi) || []).length !== 1) return null; // nested CASE: too uncertain
    const outs = [...e.matchAll(/\b(then|else)\s+([\s\S]*?)(?=\s+\b(?:when|else|end)\b)/gi)].map((x) => x[2].trim());
    if (!outs.length) return null;
    const vals = [];
    for (const o of outs) {
      if (new RegExp("^" + STR + "$").test(o)) vals.push({ v: o.slice(1, -1).replace(/''/g, "'"), q: true });
      else if (/^(true|false)$/i.test(o)) vals.push({ v: lc(o) === "true", q: false });
      else if (/^null$/i.test(o)) continue;
      else return null;
    }
    const kinds = new Set(vals.map((x) => x.q));
    if (kinds.size !== 1) return null;
    const seen = new Set(), out = [];
    vals.forEach((x) => { const k = String(x.v); if (!seen.has(k)) { seen.add(k); out.push(x.v); } });
    return { values: out, quote: vals[0].q };
  }
  function unionLiterals(c) { // the same column is a different literal in each branch of a UNION
    if (!Array.isArray(c.branches) || c.branches.length < 2) return null;
    const vals = [];
    for (const b of c.branches) {
      const e = String(b.expr || "").trim();
      if (!new RegExp("^" + STR + "$").test(e)) return null;
      const v = e.slice(1, -1).replace(/''/g, "'"); if (!vals.includes(v)) vals.push(v);
    }
    return { values: vals, quote: true };
  }
  const coalesceDefault = (expr) => /^coalesce\s*\([\s\S]*,\s*('(?:[^']|'')*'|-?\d+(?:\.\d+)?|true|false|current_date|current_timestamp(?:\(\))?)\s*\)$/i.test(String(expr || "").trim());
  const isCount = (expr) => /^count\s*\(/i.test(String(expr || "").trim());
  const isRowNumber = (expr) => /^(row_number|rank|dense_rank)\s*\(\s*\)\s*over\b/i.test(String(expr || "").trim());
  const isSurrogate = (expr) => /\b(generate_surrogate_key|surrogate_key)\s*\(/i.test(String(expr || ""));

  /* ---------------------------------------------------------- the rules */
  function suggest(result) {
    const t = I().t;
    const models = result.models.filter((m) => m.kind === "model");
    const hasUtils = (result.project.packages || []).some((p) => /dbt_utils|dbt-utils/i.test(p)) || result.models.some((m) => /\bdbt_utils\./.test(m.sql || ""));
    const keys = new Map(); // model -> Map(col -> how the key was found)
    const proposals = [], skipped = [], keyless = [];
    let seq = 0;
    const add = (m, column, test, args, reason, vars, opts) => {
      opts = opts || {};
      proposals.push({ id: "t" + (++seq), model: m.name, column, test, args: args || {}, reason, vars: vars || {}, confidence: opts.confidence || "high", needs: opts.needs || "", selected: opts.selected !== false && !(opts.needs && !hasUtils) });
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

    /* 2. foreign keys, other columns */
    const keyOwners = new Map(); // key column name -> [model]
    keys.forEach((k, name) => k.forEach((_, col) => { const n = lc(col); if (!keyOwners.has(n)) keyOwners.set(n, []); keyOwners.get(n).push({ model: name, col }); }));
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
            add(m, c.name, "relationships", { to: `ref('${best.model}')`, field: best.col }, up.has(best.model) ? "{col} looks like a foreign key to {to}.{field}, the key of a model this one reads: every value should exist there." : "{col} looks like a foreign key to {to}.{field}, the key of that model: every value should exist there.", { col: c.name, to: best.model, field: best.col }, { confidence: up.has(best.model) ? "high" : "medium" });
          }
        }
        if (k.has(c.name)) return;
        const lit = caseLiterals(c.expr) || unionLiterals(c);
        if (lit && lit.values.length >= 2 && lit.values.length <= 25 && !ex.has(c.name, "accepted_values")) {
          const args = { values: lit.values }; if (!lit.quote) args.quote = false;
          add(m, c.name, "accepted_values", args, c.branches ? "Each part of the UNION gives {col} a fixed value: only {values} can appear." : "{col} is computed by a CASE that only returns {values}.", { col: c.name, values: lit.values.map((v) => (lit.quote ? `'${v}'` : String(v))).join(", ") });
        }
        if (coalesceDefault(c.expr) && !ex.has(c.name, "not_null")) add(m, c.name, "not_null", {}, "{col} is a COALESCE with a default value, so it should never be empty.", { col: c.name });
        if ((isCount(c.expr) || isRowNumber(c.expr)) && !ex.has(c.name, "accepted_range")) {
          const min = isCount(c.expr) ? 0 : 1;
          add(m, c.name, "dbt_utils.accepted_range", { min_value: min }, isCount(c.expr) ? "{col} is a COUNT: it can never be negative." : "{col} is a row number: it starts at 1.", { col: c.name }, { needs: "dbt_utils" });
        }
      });
    });

    const eligible = models.filter((m) => m.materialization !== "ephemeral");
    const cols = eligible.reduce((a, m) => a + m.columns.filter((c) => !c.notProduced).length, 0);
    const colsUntested = eligible.reduce((a, m) => a + m.columns.filter((c) => !c.notProduced && !(c.tests || []).length).length, 0);
    return {
      proposals, skipped, keyless, hasUtils,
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
  const group = (list) => { // model -> { model: [p], cols: Map(col -> [p]) }
    const g = new Map();
    list.forEach((p) => { if (!g.has(p.model)) g.set(p.model, { model: [], cols: new Map() }); const e = g.get(p.model); if (!p.column) e.model.push(p); else { if (!e.cols.has(p.column)) e.cols.set(p.column, []); e.cols.get(p.column).push(p); } });
    return g;
  };
  function newFile(groups, key, t, withReason) {
    const out = ["version: 2", "", "models:"];
    groups.forEach((e, name) => {
      out.push("  - name: " + scalar(name));
      if (e.model.length) { out.push("    " + key + ":"); e.model.forEach((p) => out.push(...testLines(p, 6, withReason, t))); }
      if (e.cols.size) {
        out.push("    columns:");
        e.cols.forEach((ps, col) => { out.push("      - name: " + scalar(col), "        " + key + ":"); ps.forEach((p) => out.push(...testLines(p, 10, withReason, t))); });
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
      if (e.model.length) ok = addTests(it.i, it.end, it.kInd, e.model) && ok;
      for (const [col, ps] of e.cols) {
        if (!ok) break;
        const it2 = items(top + 1, blockEnd(top, 0, true)).find((x) => lc(x.name) === lc(name));
        const ck = findKey(it2.i, it2.end, it2.kInd, ["columns"]);
        if (!ck) { insert(lastContent(it2.i, it2.end) + 1, [sp(it2.kInd) + "columns:", sp(it2.kInd + 2) + "- name: " + scalar(col), sp(it2.kInd + 4) + key + ":"].concat(...ps.map((p) => testLines(p, it2.kInd + 6, withReason, t)))); continue; }
        if (ck.rest !== "") { ok = false; break; }
        const cEnd = blockEnd(ck.i, it2.kInd, true);
        const citems = items(ck.i + 1, cEnd);
        const ci = citems.find((x) => lc(x.name) === lc(col));
        if (ci) { ok = addTests(ci.i, ci.end, ci.kInd, ps) && ok; continue; }
        const dash = citems.length ? citems[0].dash : it2.kInd + 2;
        insert(lastContent(ck.i, cEnd) + 1, [sp(dash) + "- name: " + scalar(col), sp(dash + 2) + key + ":"].concat(...ps.map((p) => testLines(p, dash + 4, withReason, t))));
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
      ["description", "config"].forEach((k) => { if (JSON.stringify(m[k]) !== JSON.stringify(nm[k])) throw new Error("changed " + k); });
    }
    for (const [name, e] of groups) {
      const nm = find(b, name); if (!nm) return false;
      if (!e.model.every((p) => tests(nm).includes(p.test))) return false;
      for (const [col, ps] of e.cols) { const nc = (nm.columns || []).find((x) => x && lc(x.name) === lc(col)); if (!nc || !ps.every((p) => tests(nc).includes(p.test))) return false; }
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

  const api = { suggest, build, mergeInto, newFile, entityOf, singular, caseLiterals };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.testgen = api;
})(typeof window !== "undefined" ? window : globalThis);
