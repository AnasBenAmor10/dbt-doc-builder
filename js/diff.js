/* Compare two analyses of a dbt project ("before" and "after"): what was added, removed or changed, and what might break. */
(function (root) {
  "use strict";
  const P = () => root.DbtDoc.project;
  const normSql = (s) => String(s || "").replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const normExpr = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const setDiff = (a, b) => ({ added: b.filter((x) => !a.includes(x)), removed: a.filter((x) => !b.includes(x)) });
  const short = (t) => { const v = String(t || "").replace(/\s+/g, " ").trim(); return v ? `"${v.length > 80 ? v.slice(0, 77) + "…" : v}"` : "(none)"; };
  // the column references of a model column that match no column of its inputs, through the whole upstream chain
  const brokenOf = (res, model, col) => {
    const out = [];
    res.trace(model, col).nodes.forEach((n) => (n.missing || []).forEach((x) => out.push(`${x.ref} not found in ${x.inputs.map((i) => i.replace(/^(model|source|ext):/, "")).join(" / ") || "its inputs"}${n.label !== model ? ` (in ${n.label})` : ""}`)));
    return [...new Set(out)];
  };
  // "a → b" for a lineage, or what broke it
  const lineageText = (l) => `[${l.before.join(", ")}] → ${l.broken ? "broken lineage: " + l.broken.join("; ") : "[" + l.after.join(", ") + "]"}`;
  const leafSig = (res, model, col) => res.trace(model, col).leaves.map((l) => `${l.label}.${l.col}`).sort();

  function compare(before, after) {
    const bm = before.modelMap, am = after.modelMap;
    const out = { before: { name: before.project.name, from: before.loadedFrom || "", generatedAt: (before.meta && before.meta.generatedAt) || "" }, after: { name: after.project.name, from: after.loadedFrom || "" },
      models: { added: [], removed: [], changed: [] }, sources: { added: [], removed: [], changed: [] }, breaking: [], impacted: [], summary: {} };

    after.models.forEach((m) => { if (!bm.has(m.name)) out.models.added.push({ name: m.name, kind: m.kind, layer: m.layer, columns: m.columns.length, isFinal: m.isFinal }); });
    before.models.forEach((m) => {
      if (am.has(m.name)) return;
      const users = m.downstream.filter((d) => am.has(d));
      out.models.removed.push({ name: m.name, kind: m.kind, layer: m.layer, columns: m.columns.length, usedBy: users });
      if (users.length) out.breaking.push({ kind: "model removed", model: m.name, column: "", usedBy: users });
    });

    after.models.forEach((a) => {
      const b = bm.get(a.name); if (!b) return;
      const changes = [], cols = { added: [], removed: [], lineage: [], expression: [], types: [], descriptions: [] };
      if ((b.description || "") !== (a.description || "")) changes.push({ type: "description", detail: `${short(b.description)} → ${short(a.description)}`, before: b.description || "", after: a.description || "" });
      if (b.tableName && a.tableName && b.tableName.toLowerCase() !== a.tableName.toLowerCase()) changes.push({ type: "table name (alias)", detail: `${b.tableName} → ${a.tableName}` });
      const tg = setDiff(b.tags || [], a.tags || []);
      if (tg.added.length || tg.removed.length) changes.push({ type: "tags", detail: `${tg.added.map((x) => "+" + x).concat(tg.removed.map((x) => "-" + x)).join(" ")}` });
      if (b.materialization !== a.materialization) changes.push({ type: "materialization", detail: `${b.materialization} → ${a.materialization}` });
      const bi = b.incremental, ai = a.incremental;
      if ((bi && bi.strategy) !== (ai && ai.strategy) && (bi || ai)) changes.push({ type: "incremental strategy", detail: `${(bi && (bi.strategy || "default")) || "-"} → ${(ai && (ai.strategy || "default")) || "-"}` });
      if (bi && ai && bi.uniqueKey !== ai.uniqueKey) changes.push({ type: "unique key", detail: `${bi.uniqueKey || "none"} → ${ai.uniqueKey || "none"}` });
      if (b.sql && a.sql && normSql(b.sql) !== normSql(a.sql)) changes.push({ type: "SQL", detail: "the code changed" });
      const up = setDiff(b.upstream.concat(b.upstreamSources).sort(), a.upstream.concat(a.upstreamSources).sort());
      up.added.forEach((x) => changes.push({ type: "input added", detail: x.replace(/^source:/, "") }));
      up.removed.forEach((x) => changes.push({ type: "input removed", detail: x.replace(/^source:/, "") }));
      const bc = new Map(b.columns.map((c) => [c.name, c])), ac = new Map(a.columns.map((c) => [c.name, c]));
      ac.forEach((c, n) => { if (!bc.has(n)) cols.added.push(n); });
      bc.forEach((c, n) => { if (!ac.has(n)) cols.removed.push(n); });
      ac.forEach((c, n) => {
        const o = bc.get(n); if (!o) return;
        if (o.dataType && c.dataType && o.dataType !== c.dataType) cols.types.push({ col: n, before: o.dataType, after: c.dataType });
        if ((o.description || "") !== (c.description || "")) cols.descriptions.push({ col: n, before: o.description || "", after: c.description || "" });
        const ls = leafSig(before, a.name, n), ln = leafSig(after, a.name, n);
        // a column that reads something its input no longer has: say so instead of an empty lineage
        const broken = brokenOf(after, a.name, n);
        if (ls.join() !== ln.join() || (broken.length && !brokenOf(before, a.name, n).length)) cols.lineage.push({ col: n, before: ls, after: ln, broken: broken.length ? broken : undefined });
        else if (normExpr(o.expr) !== normExpr(c.expr) && (o.expr || c.expr)) cols.expression.push({ col: n, before: o.expr, after: c.expr });
      });
      cols.removed.forEach((n) => {
        const used = P().impact(before, "model:" + a.name, n).models.map((x) => x.name).filter((x) => am.has(x));
        if (used.length) out.breaking.push({ kind: "column removed", model: a.name, column: n, usedBy: used });
      });
      cols.types.forEach((t) => {
        const used = P().impact(before, "model:" + a.name, t.col).models.map((x) => x.name).filter((x) => am.has(x));
        if (used.length) out.breaking.push({ kind: "column type changed", model: a.name, column: `${t.col} (${t.before} → ${t.after})`, usedBy: used });
      });
      if (changes.length || cols.added.length || cols.removed.length || cols.lineage.length || cols.expression.length || cols.types.length || cols.descriptions.length) out.models.changed.push({ name: a.name, layer: a.layer, isFinal: a.isFinal, changes, columns: cols, sql: changes.some((c) => c.type === "SQL") ? { before: b.sql, after: a.sql } : null });
    });

    const bs = new Map(before.sources.map((s) => [s.id, s])), as = new Map(after.sources.map((s) => [s.id, s]));
    as.forEach((s, id) => { if (!bs.has(id)) out.sources.added.push({ id: id.replace(/^source:/, ""), usedBy: s.usedBy }); });
    bs.forEach((s, id) => {
      if (!as.has(id)) { const users = s.usedBy.filter((u) => am.has(u)); out.sources.removed.push({ id: id.replace(/^source:/, ""), usedBy: users }); if (users.length) out.breaking.push({ kind: "source removed", model: id.replace(/^source:/, ""), column: "", usedBy: users }); return; }
      const d = setDiff(s.columns.map((c) => c.name), as.get(id).columns.map((c) => c.name));
      const fr = (x) => (x.freshness ? `warn ${x.freshness.warnAfter || "-"}, error ${x.freshness.errorAfter || "-"}` : "none");
      const note = fr(s) !== fr(as.get(id)) ? `freshness ${fr(s)} → ${fr(as.get(id))}` : "";
      if (d.added.length || d.removed.length || note) out.sources.changed.push({ id: id.replace(/^source:/, ""), added: d.added, removed: d.removed, note });
    });

    // everything that may be affected downstream of a change (in the new version)
    const touched = new Set(out.models.changed.map((m) => m.name).concat(out.models.added.map((m) => m.name)));
    const impacted = new Set();
    touched.forEach((n) => { const m = am.get(n); if (m) { const st = m.downstream.slice(); while (st.length) { const x = st.pop(); if (!impacted.has(x) && !touched.has(x)) { impacted.add(x); const mm = am.get(x); if (mm) st.push(...mm.downstream); } } } });
    out.impacted = [...impacted].sort();

    const sum = out.summary;
    sum.modelsAdded = out.models.added.length; sum.modelsRemoved = out.models.removed.length; sum.modelsChanged = out.models.changed.length;
    sum.columnsAdded = out.models.changed.reduce((a, m) => a + m.columns.added.length, 0);
    sum.columnsRemoved = out.models.changed.reduce((a, m) => a + m.columns.removed.length, 0);
    sum.lineageChanged = out.models.changed.reduce((a, m) => a + m.columns.lineage.length, 0);
    sum.lineageBroken = out.models.changed.reduce((a, m) => a + m.columns.lineage.filter((l) => l.broken).length, 0);
    sum.descriptionsChanged = out.models.changed.reduce((a, m) => a + m.changes.filter((c) => c.type === "description").length + m.columns.descriptions.length, 0);
    sum.sourcesAdded = out.sources.added.length; sum.sourcesRemoved = out.sources.removed.length;
    sum.breaking = out.breaking.length; sum.impacted = out.impacted.length;
    sum.finalImpacted = out.impacted.filter((n) => am.get(n) && am.get(n).isFinal).length + out.models.changed.filter((m) => m.isFinal).length;
    sum.same = !(sum.modelsAdded || sum.modelsRemoved || sum.modelsChanged || out.sources.added.length || out.sources.removed.length || out.sources.changed.length);
    return out;
  }

  // project names, with where each version was loaded from when both versions have the same name
  function label(v, d) { return d.before.name === d.after.name && v.from && d.before.from !== d.after.from ? `${v.name} (${v.from})` : v.name; }
  function toMarkdown(d) {
    const L = [], s = d.summary;
    L.push(`# Changes: ${label(d.before, d)} → ${label(d.after, d)}`, "");
    L.push(`- Models added: **${s.modelsAdded}**, removed: **${s.modelsRemoved}**, changed: **${s.modelsChanged}**`, `- Columns added: **${s.columnsAdded}**, removed: **${s.columnsRemoved}**, lineage changed: **${s.lineageChanged}**`, `- Possibly breaking: **${s.breaking}**; downstream models to re-check: **${s.impacted}**`, "");
    if (d.breaking.length) { L.push("## Possibly breaking", "", "| Change | Where | Used by |", "|---|---|---|"); d.breaking.forEach((b) => L.push(`| ${b.kind} | ${b.model}${b.column ? "." + b.column : ""} | ${b.usedBy.join(", ")} |`)); L.push(""); }
    if (d.models.added.length) { L.push("## Models added", ""); d.models.added.forEach((m) => L.push(`- ${m.name} (${m.layer}, ${m.columns} columns)`)); L.push(""); }
    if (d.models.removed.length) { L.push("## Models removed", ""); d.models.removed.forEach((m) => L.push(`- ${m.name}${m.usedBy.length ? ` (still referenced by ${m.usedBy.join(", ")})` : ""}`)); L.push(""); }
    if (d.models.changed.length) {
      L.push("## Models changed", "");
      d.models.changed.forEach((m) => {
        L.push(`### ${m.name}`);
        m.changes.forEach((c) => L.push(`- ${c.type}: ${c.detail}`));
        if (m.columns.added.length) L.push(`- columns added: ${m.columns.added.join(", ")}`);
        if (m.columns.removed.length) L.push(`- columns removed: ${m.columns.removed.join(", ")}`);
        m.columns.types.forEach((t) => L.push(`- type of ${t.col}: ${t.before} → ${t.after}`));
        m.columns.lineage.forEach((l) => L.push(`- lineage of ${l.col}: ${lineageText(l)}`));
        m.columns.descriptions.forEach((l) => L.push(`- description of ${l.col}: ${short(l.before)} → ${short(l.after)}`));
        m.columns.expression.forEach((l) => L.push(`- expression of ${l.col} changed`));
        L.push("");
      });
    }
    if (d.sources.added.length || d.sources.removed.length || d.sources.changed.length) {
      L.push("## Sources", "");
      d.sources.added.forEach((x) => L.push(`- added: ${x.id}`)); d.sources.removed.forEach((x) => L.push(`- removed: ${x.id}`));
      d.sources.changed.forEach((x) => L.push(`- ${x.id}: +[${x.added.join(", ")}] -[${x.removed.join(", ")}]${x.note ? " " + x.note : ""}`)); L.push("");
    }
    if (d.impacted.length) L.push("## Downstream models to re-check", "", d.impacted.join(", "), "");
    return L.join("\n");
  }

  function csvRows(d) {
    const rows = [];
    d.models.added.forEach((m) => rows.push({ type: "model added", where: m.name, detail: `${m.layer}, ${m.columns} columns` }));
    d.models.removed.forEach((m) => rows.push({ type: "model removed", where: m.name, detail: m.usedBy.length ? "still used by " + m.usedBy.join(", ") : "" }));
    d.models.changed.forEach((m) => {
      m.changes.forEach((c) => rows.push({ type: c.type, where: m.name, detail: c.detail }));
      m.columns.added.forEach((c) => rows.push({ type: "column added", where: `${m.name}.${c}`, detail: "" }));
      m.columns.removed.forEach((c) => rows.push({ type: "column removed", where: `${m.name}.${c}`, detail: "" }));
      m.columns.types.forEach((c) => rows.push({ type: "column type", where: `${m.name}.${c.col}`, detail: `${c.before} → ${c.after}` }));
      m.columns.lineage.forEach((c) => rows.push({ type: c.broken ? "lineage broken" : "lineage changed", where: `${m.name}.${c.col}`, detail: lineageText(c) }));
      m.columns.descriptions.forEach((c) => rows.push({ type: "column description", where: `${m.name}.${c.col}`, detail: `${short(c.before)} → ${short(c.after)}` }));
      m.columns.expression.forEach((c) => rows.push({ type: "expression changed", where: `${m.name}.${c.col}`, detail: `${c.before} → ${c.after}` }));
    });
    d.sources.added.forEach((x) => rows.push({ type: "source added", where: x.id, detail: "" }));
    d.sources.removed.forEach((x) => rows.push({ type: "source removed", where: x.id, detail: "" }));
    d.sources.changed.forEach((x) => rows.push({ type: "source columns", where: x.id, detail: `+[${x.added.join(", ")}] -[${x.removed.join(", ")}]${x.note ? " " + x.note : ""}` }));
    d.breaking.forEach((b) => rows.push({ type: "POSSIBLY BREAKING: " + b.kind, where: b.model + (b.column ? "." + b.column : ""), detail: "used by " + b.usedBy.join(", ") }));
    return rows;
  }

  /* line by line comparison of two texts -> rows for a side-by-side view: { t: "eq"|"del"|"add"|"chg", l: {n, s}|null, r: {n, s}|null } */
  function lineDiff(before, after) {
    const A = String(before || "").replace(/\r\n?/g, "\n").split("\n"), B = String(after || "").replace(/\r\n?/g, "\n").split("\n");
    const key = (x) => x.trim().replace(/\s+/g, " ");
    let s = 0; while (s < A.length && s < B.length && key(A[s]) === key(B[s])) s++;
    let ea = A.length, eb = B.length; while (ea > s && eb > s && key(A[ea - 1]) === key(B[eb - 1])) { ea--; eb--; }
    const ops = []; // [type, indexA, indexB]
    for (let i = 0; i < s; i++) ops.push(["eq", i, i]);
    const n = ea - s, m = eb - s;
    if (n * m > 4e6) { for (let i = s; i < ea; i++) ops.push(["del", i, -1]); for (let j = s; j < eb; j++) ops.push(["add", -1, j]); }
    else {
      const L = []; for (let i = 0; i <= n; i++) L.push(new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = key(A[s + i]) === key(B[s + j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (key(A[s + i]) === key(B[s + j])) { ops.push(["eq", s + i, s + j]); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) { ops.push(["del", s + i, -1]); i++; }
        else { ops.push(["add", -1, s + j]); j++; }
      }
      while (i < n) ops.push(["del", s + i++, -1]);
      while (j < m) ops.push(["add", -1, s + j++]);
    }
    for (let k = 0; k < A.length - ea; k++) ops.push(["eq", ea + k, eb + k]);
    const rows = [];
    for (let k = 0; k < ops.length;) {
      if (ops[k][0] === "eq") { rows.push({ t: "eq", l: { n: ops[k][1] + 1, s: A[ops[k][1]] }, r: { n: ops[k][2] + 1, s: B[ops[k][2]] } }); k++; continue; }
      const dels = [], adds = [];
      while (k < ops.length && ops[k][0] !== "eq") { (ops[k][0] === "del" ? dels : adds).push(ops[k]); k++; }
      for (let x = 0; x < Math.max(dels.length, adds.length); x++) {
        const d = dels[x], a = adds[x];
        rows.push({ t: d && a ? "chg" : d ? "del" : "add", l: d ? { n: d[1] + 1, s: A[d[1]] } : null, r: a ? { n: a[2] + 1, s: B[a[2]] } : null });
      }
    }
    return rows;
  }

  const api = { lineDiff, compare, toMarkdown, csvRows, label, lineageText, CSV_HEADERS: ["type", "where", "detail"] };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.diff = api;
})(typeof window !== "undefined" ? window : globalThis);
