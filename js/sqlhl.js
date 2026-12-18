/* SQL colouring for the "Show SQL" boxes: keywords, functions, strings, numbers, comments and Jinja ({{ }}, {% %}, {# #}).
   highlight(sql) -> HTML (everything is escaped). No dependency. */
(function (root) {
  "use strict";
  const KW = new Set(("select from where join left right inner outer full cross natural on using and or not as group by order having limit offset union all intersect except minus distinct " +
    "case when then else end with recursive over partition rows range unbounded preceding following current row in is null like ilike rlike between exists any some " +
    "create replace table view temporary temp transient insert into values update set delete merge matched truncate drop alter add column if " +
    "qualify lateral flatten pivot unpivot sample tablesample asc desc nulls first last true false interval collate escape returning " +
    "primary key foreign references default unique grant revoke begin commit rollback").split(/\s+/));
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const span = (c, t) => `<span class="sq-${c}">${esc(t)}</span>`;

  function highlight(sql) {
    const s = String(sql == null ? "" : sql), n = s.length;
    let out = "", i = 0;
    while (i < n) {
      const c = s[i], two = s.substr(i, 2);
      let j;
      if (two === "--") { j = s.indexOf("\n", i); if (j < 0) j = n; out += span("c", s.slice(i, j)); i = j; continue; }
      if (two === "/*") { j = s.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; out += span("c", s.slice(i, j)); i = j; continue; }
      if (two === "{{" || two === "{%" || two === "{#") {
        const close = two === "{{" ? "}}" : two === "{%" ? "%}" : "#}";
        j = s.indexOf(close, i + 2); j = j < 0 ? n : j + 2; out += span(two === "{#" ? "c" : "j", s.slice(i, j)); i = j; continue;
      }
      if (c === "'") { // string, '' is an escaped quote
        j = i + 1; while (j < n) { if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } j++; break; } j++; }
        out += span("s", s.slice(i, j)); i = j; continue;
      }
      if (c === '"' || c === "`") { j = s.indexOf(c, i + 1); j = j < 0 ? n : j + 1; out += span("i", s.slice(i, j)); i = j; continue; }
      if (/[0-9]/.test(c) && !/[A-Za-z0-9_$]/.test(s[i - 1] || "")) {
        j = i + 1; while (j < n && /[0-9._eE]/.test(s[j])) j++;
        out += span("n", s.slice(i, j)); i = j; continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        j = i + 1; while (j < n && /[A-Za-z0-9_$]/.test(s[j])) j++;
        const w = s.slice(i, j); let k = j; while (k < n && (s[k] === " " || s[k] === "\t")) k++;
        if (s[k] === "(" && !/^(and|or|not|in|on|as|over|then|else|when|exists|using|from|where|select|by|values|between|like)$/i.test(w)) out += span("f", w);
        else if (KW.has(w.toLowerCase())) out += span("k", w);
        else out += esc(w);
        i = j; continue;
      }
      out += esc(c); i++;
    }
    return out;
  }

  const api = { highlight };
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.sqlhl = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
