/* Minimal YAML reader for dbt files (schema.yml, sources.yml, dbt_project.yml).
   Supports: nested maps, lists (of scalars or maps), inline [..] and {..}, quoted strings,
   block scalars (| and >), comments. No anchors/tags. Never throws: returns null on failure. */
(function (root) {
  "use strict";

  function stripComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === q && s[i - 1] !== "\\") q = null; continue; }
      if (c === '"' || c === "'") { if (i === 0 || /[\s:\[\{,\-]/.test(s[i - 1])) q = c; continue; }
      if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
    }
    return s;
  }

  function scalar(v) {
    v = v.trim();
    if (v === "") return null;
    if (v[0] === '"' && v[v.length - 1] === '"' && v.length > 1) return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
    if (v[0] === "'" && v[v.length - 1] === "'" && v.length > 1) return v.slice(1, -1).replace(/''/g, "'");
    if (/^(true|True|TRUE)$/.test(v)) return true;
    if (/^(false|False|FALSE)$/.test(v)) return false;
    if (/^(null|~|Null|NULL)$/.test(v)) return null;
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    return v;
  }

  // flow collections: [a, b, {c: d}]
  function splitTop(s) {
    const out = []; let depth = 0, q = null, cur = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      if (c === "," && depth === 0) { out.push(cur); cur = ""; continue; }
      cur += c;
    }
    if (cur.trim() !== "") out.push(cur);
    return out;
  }

  function flow(v) {
    v = v.trim();
    if (v[0] === "[" && v[v.length - 1] === "]") return splitTop(v.slice(1, -1)).map(flow);
    if (v[0] === "{" && v[v.length - 1] === "}") {
      const o = {};
      splitTop(v.slice(1, -1)).forEach((p) => {
        const i = p.indexOf(":");
        if (i < 0) return;
        o[String(scalar(p.slice(0, i)))] = flow(p.slice(i + 1));
      });
      return o;
    }
    return scalar(v);
  }

  function value(v) {
    v = v.trim();
    // jinja such as {{ doc('x') }} or {{ var('y') }} is kept as a string
    if (/^\{\{/.test(v)) return v;
    try { return flow(v); } catch (e) { return v; }
  }

  const KEY = /^("[^"]*"|'[^']*'|[^\s:#][^:#]*?)\s*:(?:\s+(.*))?$/;

  function parse(text) {
    try {
      const raw = String(text).replace(/\r/g, "").split("\n");
      const L = raw.map((line) => {
        if (/^\s*$/.test(line)) return { blank: true, raw: "" };
        const indent = line.match(/^ */)[0].length;
        return { indent, text: stripComment(line.slice(indent)).replace(/\s+$/, ""), raw: line.slice(indent) };
      }).map((l) => (l.text === "" && !l.blank ? { blank: true, raw: "" } : l));
      let i = 0;
      const skipBlank = () => { while (i < L.length && L[i].blank) i++; };

      function blockScalar(parentIndent, style) {
        const lines = [];
        let ind = null;
        while (i < L.length) {
          const l = L[i];
          if (l.blank) { lines.push(""); i++; continue; }
          if (l.indent <= parentIndent) break;
          if (ind === null) ind = l.indent;
          lines.push(" ".repeat(Math.max(0, l.indent - ind)) + l.raw);
          i++;
        }
        while (lines.length && lines[lines.length - 1] === "") lines.pop();
        return style.startsWith(">") ? lines.join(" ").replace(/\s+/g, " ").trim() : lines.join("\n");
      }

      function node(indent) {
        skipBlank();
        if (i >= L.length) return null;
        const l = L[i];
        if (/^-(\s|$)/.test(l.text)) return list(l.indent);
        return map(l.indent);
      }

      function list(indent) {
        const out = [];
        while (true) {
          skipBlank();
          if (i >= L.length || L[i].indent !== indent || !/^-(\s|$)/.test(L[i].text)) break;
          const rest = L[i].text.replace(/^-\s*/, "");
          const offset = L[i].text.length - rest.length;
          if (rest === "") {
            i++;
            skipBlank();
            if (i < L.length && L[i].indent > indent) out.push(node(L[i].indent)); else out.push(null);
          } else if (KEY.test(rest) && !/^["'\[{]/.test(rest.split(":")[0]) || (KEY.test(rest) && /^["']/.test(rest))) {
            // "- key: value" starts a map whose indent is indent+offset
            L[i] = { indent: indent + offset, text: rest, raw: rest };
            out.push(map(indent + offset));
          } else {
            i++;
            out.push(value(rest));
          }
        }
        return out;
      }

      function map(indent) {
        const out = {};
        while (true) {
          skipBlank();
          if (i >= L.length || L[i].indent !== indent) break;
          if (/^-(\s|$)/.test(L[i].text)) break;
          const m = L[i].text.match(KEY);
          if (!m) { i++; continue; }
          let key = m[1];
          if ((key[0] === '"' || key[0] === "'") && key[key.length - 1] === key[0]) key = key.slice(1, -1);
          let v = m[2];
          i++;
          if (v === undefined || v === "") {
            skipBlank();
            if (i < L.length && L[i].indent > indent) out[key] = node(L[i].indent);
            else if (i < L.length && L[i].indent === indent && /^-(\s|$)/.test(L[i].text)) out[key] = list(indent);
            else out[key] = null;
          } else if (/^[|>][+-]?\d*$/.test(v.trim())) {
            out[key] = blockScalar(indent, v.trim());
          } else {
            // plain multi-line scalar continuation
            let full = v;
            const startsFlow = /^[\[{]/.test(v.trim());
            if (!startsFlow) {
              while (i < L.length && !L[i].blank && L[i].indent > indent && !KEY.test(L[i].text)) { full += " " + L[i].text; i++; }
            }
            out[key] = value(full);
          }
        }
        return out;
      }

      skipBlank();
      return node(i < L.length ? L[i].indent : 0);
    } catch (e) {
      return null;
    }
  }

  const api = { parse };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.yaml = api;
})(typeof window !== "undefined" ? window : globalThis);
