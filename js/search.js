/* Global search: models, source tables, columns, descriptions, tags and the SQL code.
   Pure functions (no DOM), also used by the tests under Node.
   build(result)                      -> index
   run(index, query, {mode, limit})   -> { groups: [{type, label, items}], total, shown, hasCode }
   ranges(text, query, mode)          -> [[start, end], ...] positions to highlight in `text` */
(function (root) {
  "use strict";

  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  /* text positions matched by the query: a plain substring, else (tolerant mode) the letters in order */
  function ranges(text, query, mode) {
    const t = norm(text), q = norm(query).trim();
    if (!q) return [];
    const at = t.indexOf(q);
    if (at >= 0) return [[at, at + q.length]];
    if (mode === "exact") return [];
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length > 1) { // every word somewhere
      const out = []; for (const w of words) { const i = t.indexOf(w); if (i < 0) return []; out.push([i, i + w.length]); }
      return out.sort((a, b) => a[0] - b[0]);
    }
    const out = []; let j = 0;
    for (let i = 0; i < t.length && j < q.length; i++) {
      if (t[i] === q[j]) { out.push([i, i + 1]); j++; }
    }
    return j === q.length ? out : [];
  }

  /* how well `text` matches: 0 = no match. Whole name > start of name > start of a word > inside > letters in order */
  function score(text, query, mode) {
    const t = norm(text), q = norm(query).trim();
    if (!q || !t) return 0;
    if (t === q) return 100;
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length > 1) { let s = 0; for (const w of words) { const x = score(text, w, mode); if (!x) return 0; s += x; } return Math.round(s / words.length) * 0.9; }
    const i = t.indexOf(q);
    if (i === 0) return 85;
    if (i > 0) return /[^a-z0-9]/.test(t[i - 1]) ? 75 : 60;
    if (mode === "exact") return 0;
    let j = 0, first = -1, last = -1;
    for (let k = 0; k < t.length && j < q.length; k++) if (t[k] === q[j]) { if (first < 0) first = k; last = k; j++; }
    if (j < q.length) return 0;
    const span = last - first + 1; // tighter = better
    return Math.max(10, 45 - Math.min(30, (span - q.length) * 2));
  }

  function build(result) {
    const entries = [];
    const modelLabel = (m) => m.name;
    // "staging · staging" says nothing: the folder is shown alone when it starts with the layer
    const whereOf = (m) => { const f = m.folder || "", l = m.layer || ""; return !f || f === l ? l : !l || f.split("/")[0] === l ? f : l + " · " + f; };
    result.models.forEach((m) => {
      entries.push({ type: m.kind === "seed" ? "seed" : "model", model: m.name, name: m.name, alt: [m.tableName, m.path], where: whereOf(m), desc: m.description || "", tags: m.tags || [], layer: m.layer, kind: m.kind });
      (m.columns || []).forEach((c) => entries.push({ type: "column", model: m.name, name: c.name, alt: [], where: modelLabel(m), desc: c.description || "", dataType: c.dataType || "", kindCol: c.kind, expr: c.expr || "", layer: m.layer, isSource: false }));
    });
    (result.sources || []).forEach((s) => {
      const label = `${s.source}.${s.table}`;
      entries.push({ type: "source", name: label, alt: [s.identifier, s.schema, s.database], where: [s.database, s.schema].filter(Boolean).join("."), desc: s.description || "", tags: s.tags || [], sourceId: s.id });
      (s.columns || []).forEach((c) => entries.push({ type: "column", model: label, name: c.name, alt: [], where: label, desc: c.description || "", dataType: c.dataType || "", isSource: true, sourceId: s.id }));
    });
    const tagCount = new Map();
    result.models.forEach((m) => (m.tags || []).forEach((t) => tagCount.set(t, (tagCount.get(t) || 0) + 1)));
    tagCount.forEach((n, t) => entries.push({ type: "tag", name: t, alt: [], where: `${n} model${n === 1 ? "" : "s"}`, desc: "", count: n }));
    const code = result.models.filter((m) => m.sql).map((m) => ({ model: m.name, layer: m.layer, lines: String(m.sql).replace(/\r\n?/g, "\n").split("\n") }));
    return { entries, code, hasCode: code.length > 0 };
  }

  const LABELS = { model: "Models", seed: "Seeds", source: "Source tables", column: "Columns", code: "Code", tag: "Tags" };
  const ORDER = ["model", "seed", "source", "column", "tag", "code"];

  function run(index, query, opts) {
    const o = opts || {}, mode = o.mode === "exact" ? "exact" : "tolerant", limit = o.limit || 30;
    const q = String(query || "").trim();
    if (!q) return { groups: [], total: 0, shown: 0, hasCode: index.hasCode };
    const hits = [];
    index.entries.forEach((e) => {
      let best = score(e.name, q, mode), field = "name";
      if (e.type === "column" && best) best -= 3; // a model, a seed or a source named like this comes before the same column name repeated everywhere
      (e.alt || []).forEach((a) => { const s = a ? score(a, q, mode) * 0.85 : 0; if (s > best) { best = s; field = "alias"; } });
      (e.tags || []).forEach((t) => { const s = score(t, q, mode) * 0.6; if (s > best) { best = s; field = "tag"; } });
      if (e.desc) { const s = score(e.desc, q, "exact") * 0.4; if (s > best) { best = s; field = "description"; } }
      if (best > 0) hits.push(Object.assign({ score: best, field }, e));
    });
    if (q.length >= 3) { // code: plain text only (letters in order would match everything)
      const nq = norm(q), perModel = 3;
      index.code.forEach((m) => {
        let n = 0;
        for (let i = 0; i < m.lines.length && n < perModel; i++) {
          if (norm(m.lines[i]).includes(nq.replace(/\s+/g, " ")) || (nq.includes(" ") && nq.split(/\s+/).every((w) => norm(m.lines[i]).includes(w)))) {
            hits.push({ type: "code", model: m.model, name: m.model, where: `line ${i + 1}`, layer: m.layer, line: i + 1, snippet: m.lines.slice(Math.max(0, i - 2), i + 3), snippetFrom: Math.max(0, i - 2) + 1, hitLine: i + 1, text: m.lines[i], score: 20, field: "code" });
            n++;
          }
        }
      });
    }
    hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const shownHits = hits.slice(0, limit);
    const groups = ORDER.map((t) => ({ type: t, label: LABELS[t], items: shownHits.filter((h) => h.type === t), total: hits.filter((h) => h.type === t).length })).filter((g) => g.items.length);
    return { groups, total: hits.length, shown: shownHits.length, hasCode: index.hasCode };
  }

  const api = { norm, score, ranges, build, run, LABELS };
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.search = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
