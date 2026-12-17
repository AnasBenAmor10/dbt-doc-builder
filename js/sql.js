/* dbt/Jinja pre-processing, SQL tokenizer and a tolerant SELECT parser (Snowflake-friendly).
   Goal: understand SELECT lists, FROM/JOIN structure and CTEs well enough to build column-level lineage.
   It is not a full SQL parser: unsupported constructs are skipped and reported as warnings. */
(function (root) {
  "use strict";

  /* ------------------------------------------------------------------ Jinja */
  const REF_RE = /\bref\s*\(\s*(['"])([^'"]+)\1\s*(?:,\s*(['"])([^'"]+)\3)?[^)]*\)/g;
  const SRC_RE = /\bsource\s*\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3\s*\)/g;
  const clean = (s) => s.replace(/[^A-Za-z0-9]/g, "_");

  /* {% for x in [literal list] %} ... {% endfor %} is expanded once per value, as dbt would render it, so the columns
     it generates (credit_card_amount, coupon_amount...) exist. The list can be written in the loop or in a
     {% set name = [...] %} earlier in the file. A loop over anything else (a macro call, a query result) cannot be
     known without running dbt: its body is kept once and its variables are remembered, so the lineage reports it
     plainly instead of inventing a column. */
  const LIST_RE = /^\[([\s\S]*)\]$/;
  function literalList(text) {
    const m = LIST_RE.exec(String(text).trim());
    if (!m) return null;
    const body = m[1].trim();
    if (!body) return [];
    const out = [];
    const re = /\s*(?:(['"])((?:(?!\1)[^\\]|\\.)*)\1|(-?\d+(?:\.\d+)?))\s*(,|$)/y;
    let k = 0;
    while (k < body.length) {
      re.lastIndex = k;
      const x = re.exec(body);
      if (!x) return null;
      out.push(x[2] !== undefined ? x[2] : x[3]);
      k = re.lastIndex;
      if (!x[4]) break;
    }
    return k >= body.length ? out : null;
  }
  const TAG_RE = /\{%-?\s*([\s\S]*?)\s*-?%\}/g;
  function unrollLoops(text, info, depth) {
    depth = depth || 0;
    if (depth > 4 || !/\{%-?\s*for\b/.test(text)) return text;
    const lists = {};
    text.replace(/\{%-?\s*set\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\[[\s\S]*?\])\s*-?%\}/g, (_, n, v) => { const l = literalList(v); if (l) lists[n] = l; return _; });
    const tags = [];
    let m;
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(text))) tags.push({ s: m.index, e: m.index + m[0].length, t: m[1] });
    let out = "", pos = 0;
    for (let i = 0; i < tags.length; i++) {
      const fm = /^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([\s\S]+)$/.exec(tags[i].t);
      if (!fm) continue;
      let d = 0, j = i;
      for (; j < tags.length; j++) { if (/^for\b/.test(tags[j].t)) d++; else if (/^endfor\b/.test(tags[j].t)) { d--; if (d === 0) break; } }
      if (j >= tags.length) break; // unclosed loop: leave it to the tag pass
      const body = text.slice(tags[i].e, tags[j].s);
      const iter = fm[2].trim();
      const values = literalList(iter) || (lists[iter] ? lists[iter] : null);
      out += text.slice(pos, tags[i].s);
      if (values) {
        const v = fm[1];
        out += values.map((val, n) => {
          const last = n === values.length - 1, first = n === 0;
          let b = body.replace(/\{%-?\s*if\s+(not\s+)?loop\.(last|first)\s*-?%\}([\s\S]*?)(?:\{%-?\s*else\s*-?%\}([\s\S]*?))?\{%-?\s*endif\s*-?%\}/g, (_, neg, which, yes, no) => {
            let c = which === "last" ? last : first; if (neg) c = !c;
            return c ? yes : (no || "");
          });
          b = b.replace(new RegExp("\\{\\{-?\\s*" + v + "\\s*(\\|\\s*(upper|lower|trim)\\s*)?-?\\}\\}", "g"), (_, f, fn) => (fn === "upper" ? String(val).toUpperCase() : fn === "lower" ? String(val).toLowerCase() : fn === "trim" ? String(val).trim() : String(val)));
          b = b.replace(/\{\{-?\s*loop\.index0\s*-?\}\}/g, String(n)).replace(/\{\{-?\s*loop\.index\s*-?\}\}/g, String(n + 1));
          return unrollLoops(b, info, depth + 1);
        }).join("");
      } else {
        info.loops = info.loops || [];
        info.loops.push({ variable: fm[1], iterable: iter });
        out += text.slice(tags[i].s, tags[j].e);
      }
      pos = tags[j].e;
      i = j;
    }
    return out + text.slice(pos);
  }

  /* Name of a column as the warehouse keeps it. Unquoted names are not case sensitive (shown in lower case).
     A quoted name keeps its exact spelling ("Order ID", "Montant €", "OrderId"), except a plain name written all in
     upper or all in lower case ("ORDER_ID", "order_id"), which is the same column as the unquoted one. */
  const PLAIN = /^[A-Za-z_][A-Za-z0-9_$]*$/;
  function colName(v, quoted) {
    v = String(v);
    if (!quoted) return v.toLowerCase();
    if (PLAIN.test(v) && (v === v.toUpperCase() || v === v.toLowerCase())) return v.toLowerCase();
    return v;
  }

  /* placeholders (__REF__x, __JX3__...) back to the dbt code the user wrote, for anything shown to a person */
  function restorePlaceholders(text, info) {
    if (!info) return text;
    return String(text)
      .replace(/__REF__[A-Za-z0-9_]+/g, (m) => (info.placeholders[m] ? `{{ ref('${info.placeholders[m].name}') }}` : m))
      .replace(/__SRC__[A-Za-z0-9_]+/g, (m) => (info.placeholders[m] ? `{{ source('${info.placeholders[m].source}', '${info.placeholders[m].table}') }}` : m))
      .replace(/__JX(\d+)__/g, (m, n) => (info.jx[+n] ? `{{ ${info.jx[+n].text.replace(/\s+/g, " ").trim()} }}` : m))
      .replace(/'__VAR__'/g, "{{ var(...) }}")
      .replace(/__THIS__/g, "{{ this }}");
  }

  function preprocess(raw, canon) {
    const info = { config: {}, refs: [], sources: [], jx: [], placeholders: {}, snapshot: null, warnings: [] };
    const addRef = (n) => { if (!info.refs.includes(n)) info.refs.push(n); };
    const addSrc = (s, t) => { if (canon) { const c = canon(s, t); s = c[0]; t = c[1]; } if (!info.sources.some((x) => x.source === s && x.table === t)) info.sources.push({ source: s, table: t }); };
    const scan = (text) => {
      let m;
      REF_RE.lastIndex = 0;
      while ((m = REF_RE.exec(text))) addRef(m[4] || m[2]);
      SRC_RE.lastIndex = 0;
      while ((m = SRC_RE.exec(text))) addSrc(m[2], m[4]);
    };
    const strings = (text) => { const out = []; text.replace(/(['"])((?:(?!\1).)*)\1/g, (_, q, v) => { out.push(v); return _; }); return out; };

    let s = String(raw).replace(/\{#[\s\S]*?#\}/g, " ");
    s = unrollLoops(s, info);

    // {% ... %} tags. Bodies of for/snapshot are kept. Of an if/elif/else only the first branch is kept (the others are
    // alternatives, keeping them would glue two queries together). Bodies of set-blocks, macros, call-blocks are not part of the query.
    {
      const parts = s.split(/(\{%-?[\s\S]*?-?%\})/);
      const stack = [];
      let outS = "";
      const dropped = () => stack.some((f) => f.drop);
      for (const part of parts) {
        const tm = /^\{%-?([\s\S]*?)-?%\}$/.exec(part);
        if (!tm) { if (dropped()) scan(part); else outS += part; continue; }
        const t = tm[1].trim();
        const word = (t.match(/^([A-Za-z_]+)/) || [])[1] || "";
        scan(t);
        const snap = t.match(/^snapshot\s+([A-Za-z0-9_]+)/);
        if (snap) info.snapshot = snap[1];
        if (word === "if") stack.push({ type: "if", branch: 0, drop: false });
        else if (word === "elif" || word === "else") { const f = stack[stack.length - 1]; if (f && (f.type === "if" || f.type === "for")) { f.branch++; f.drop = true; } }
        else if (word === "for") stack.push({ type: "for", drop: false });
        else if (word === "set" && !/^set\s+[^=%]+=/.test(t)) stack.push({ type: "set", drop: true });
        else if (word === "macro" || word === "call" || word === "materialization" || word === "test" || word === "docs" || word === "filter" || word === "raw") stack.push({ type: word, drop: word !== "filter" && word !== "raw" });
        else if (word === "snapshot") stack.push({ type: "snapshot", drop: false });
        else if (/^end/.test(word)) { const ty = word.slice(3); for (let k = stack.length - 1; k >= 0; k--) if (stack[k].type === ty) { stack.length = k; break; } }
        if (!dropped() || /^end/.test(word)) outS += " ";
      }
      s = outS;
    }

    // {{ ... }} expressions
    const exprs = (text, fn) => { // {{ ... }} with nested {{ }} inside strings (e.g. post_hook=["{{ grant(this) }}"])
      let out = "", i = 0;
      for (;;) {
        const a = text.indexOf("{{", i);
        if (a < 0) { out += text.slice(i); break; }
        let d = 1, k = a + 2;
        while (k < text.length && d > 0) { if (text.startsWith("{{", k)) { d++; k += 2; } else if (text.startsWith("}}", k)) { d--; k += 2; } else k++; }
        if (d > 0) { out += text.slice(i); break; }   // unclosed: leave as is
        out += text.slice(i, a) + fn(text.slice(a, k), text.slice(a + 2, k - 2).replace(/^-|-$/g, ""));
        i = k;
      }
      return out;
    };
    s = exprs(s, (m, inner) => {
      const t = inner.trim();
      let mm;
      if (/^config\s*\(/.test(t)) {
        const g = (k) => { const r = t.match(new RegExp(k + "\\s*=\\s*['\"]([^'\"]+)['\"]")); return r ? r[1] : null; };
        ["materialized", "alias", "schema", "database", "unique_key", "incremental_strategy"].forEach((k) => { const v = g(k); if (v) info.config[k] = v; });
        const uk = t.match(/unique_key\s*=\s*(\[[^\]]*\]|['"][^'"]+['"])/);
        if (uk) info.config.unique_key = strings(uk[1]).join(", ");
        const osc = t.match(/on_schema_change\s*=\s*['"]([^'"]+)['"]/);
        if (osc) info.config.on_schema_change = osc[1];
        const tags = t.match(/tags\s*=\s*(\[[^\]]*\]|['"][^'"]+['"])/);
        if (tags) info.config.tags = strings(tags[1]);
        const en = t.match(/\benabled\s*=\s*(true|false)\b/i);
        if (en) info.config.enabled = en[1].toLowerCase() === "true";
        return " ";
      }
      SRC_RE.lastIndex = 0;
      if ((mm = /^source\s*\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3\s*\)$/.exec(t))) {
        const cn = canon ? canon(mm[2], mm[4]) : [mm[2], mm[4]];
        addSrc(cn[0], cn[1]);
        const ph = `__SRC__${clean(cn[0])}__${clean(cn[1])}`;
        info.placeholders[ph] = { kind: "source", source: cn[0], table: cn[1] };
        return ph;
      }
      if (/^ref\s*\(/.test(t)) {
        REF_RE.lastIndex = 0;
        const r = REF_RE.exec(t);
        if (r) {
          const name = r[4] || r[2];
          addRef(name);
          const ph = `__REF__${clean(name)}`;
          info.placeholders[ph] = { kind: "ref", name };
          return ph;
        }
      }
      if (/^(var|env_var)\s*\(/.test(t)) return "'__VAR__'";
      if (/^this$/.test(t)) return "__THIS__";
      if (/^target\./.test(t)) return "'__TARGET__'";
      if (/(^|\.)star\s*\(/.test(t)) {
        scan(t);
        const ex = t.match(/except\s*=\s*(\[[^\]]*\])/);
        const names = ex ? strings(ex[1]) : [];
        return names.length ? `* EXCLUDE (${names.join(", ")})` : "*";
      }
      scan(t);
      const id = info.jx.length;
      const loopVar = (info.loops || []).some((l) => new RegExp("^" + l.variable + "\\b").test(t));
      info.jx.push({ text: t, loopVar, strings: loopVar ? [] : strings(t).filter((x) => /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(x)) });
      return `__JX${id}__`;
    });

    return { sql: s, info };
  }

  /* -------------------------------------------------------------- Tokenizer */
  function tokenize(sql) {
    const toks = [];
    const n = sql.length;
    let i = 0;
    const push = (t, v, s, e) => toks.push({ t, v, u: t === "id" ? v.toUpperCase() : v, s, e });
    while (i < n) {
      const c = sql[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "-" && sql[i + 1] === "-") { while (i < n && sql[i] !== "\n") i++; continue; }
      if (c === "/" && sql[i + 1] === "*") { const e = sql.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
      if (c === "'") {
        const s = i; i++;
        while (i < n) { if (sql[i] === "\\") { i += 2; continue; } if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; } i++; }
        i++; push("str", sql.slice(s + 1, i - 1), s, i); continue;
      }
      if (c === "$" && sql[i + 1] === "$") { const e = sql.indexOf("$$", i + 2); const s = i; i = e < 0 ? n : e + 2; push("str", "", s, i); continue; }
      if (c === '"' || c === "`") {
        const s = i; i++; let v = "";
        while (i < n) { if (sql[i] === c) { if (sql[i + 1] === c) { v += c; i += 2; continue; } break; } v += sql[i++]; }
        i++; push("qid", v, s, i); continue;
      }
      if (/[A-Za-z_]/.test(c) || (c === "$" && /\d/.test(sql[i + 1] || ""))) {
        const s = i; i++;
        while (i < n && /[A-Za-z0-9_$]/.test(sql[i])) i++;
        push("id", sql.slice(s, i), s, i); continue;
      }
      if (/\d/.test(c)) {
        const s = i; i++;
        while (i < n && /[0-9_.eE]/.test(sql[i])) { if ((sql[i] === "e" || sql[i] === "E") && !/[\d+-]/.test(sql[i + 1] || "")) break; i++; }
        push("num", sql.slice(s, i), s, i); continue;
      }
      const three = sql.substr(i, 3), two = sql.substr(i, 2);
      if (three === "->>") { push("op", three, i, i + 3); i += 3; continue; }
      if (["::", "||", "<>", "!=", "<=", ">=", "=>", "->", "==", ":="].includes(two)) { push("op", two, i, i + 2); i += 2; continue; }
      if ("(),.;".includes(c)) { push("p", c, i, i + 1); i++; continue; }
      push("op", c, i, i + 1); i++;
    }
    return toks;
  }

  /* ----------------------------------------------------------------- Parser */
  const CLAUSE = new Set(["WHERE", "GROUP", "HAVING", "QUALIFY", "WINDOW", "ORDER", "LIMIT", "OFFSET", "FETCH", "UNION", "INTERSECT", "EXCEPT", "MINUS", "FOR"]);
  const SETOP = new Set(["UNION", "INTERSECT", "EXCEPT", "MINUS"]);
  const JOINW = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "ASOF", "OUTER", "SEMI", "ANTI"]);
  const NOT_ALIAS = new Set([...CLAUSE, ...JOINW, "ON", "USING", "LATERAL", "MATCH_CONDITION", "TABLESAMPLE", "SAMPLE", "PIVOT", "UNPIVOT", "AT", "BEFORE", "CHANGES", "INTO", "FROM", "SELECT"]);
  const NOT_ITEM_ALIAS = new Set(["AND", "OR", "NOT", "IN", "IS", "LIKE", "ILIKE", "RLIKE", "BETWEEN", "WHEN", "THEN", "ELSE", "END", "CASE", "DISTINCT", "AS", "ON", "NULL", "OVER", "FILTER", "WITHIN", "ASC", "DESC", "TRUE", "FALSE", "ESCAPE", "REGEXP", "NULLS", "FIRST", "LAST", "PRECEDING", "FOLLOWING", "ROW", "ROWS", "RANGE", "CURRENT", "UNBOUNDED", "BY", "PARTITION", "ORDER"]);

  // Slice of the SQL for an error message, widened so that it never cuts a word (or a Jinja placeholder) in two.
  function snippet(sql, start, end) {
    start = Math.max(0, start); end = Math.min(sql.length, end);
    while (start > 0 && /\w/.test(sql[start - 1])) start--;
    while (end < sql.length && /\w/.test(sql[end])) end++;
    return sql.slice(start, end);
  }

  class Parser {
    constructor(sql, toks) { this.sql = sql; this.toks = toks; this.p = 0; this.warnings = []; }
    get tok() { return this.toks[this.p]; }
    at(k) { return this.toks[this.p + (k || 0)]; }
    eof() { return this.p >= this.toks.length; }
    kw(u, k) { const t = this.at(k); return !!t && t.t === "id" && t.u === u; }
    isP(v, k) { const t = this.at(k); return !!t && t.t === "p" && t.v === v; }
    warn(m) { if (!this.warnings.includes(m)) this.warnings.push(m); }
    expectP(v) { if (!this.isP(v)) throw new Error(`expected "${v}" near "${snippet(this.sql, this.tok ? this.tok.s : this.sql.length, (this.tok ? this.tok.s : 0) + 30)}"`); this.p++; }
    matchParen(i) { // index of the ")" matching the "(" at i
      let d = 0;
      for (let k = i; k < this.toks.length; k++) {
        const t = this.toks[k];
        if (t.t === "p" && t.v === "(") d++;
        else if (t.t === "p" && t.v === ")") { d--; if (d === 0) return k; }
      }
      return this.toks.length - 1;
    }
    skipBalanced() { if (this.isP("(")) this.p = this.matchParen(this.p) + 1; else this.p++; }

    parseQuery() {
      const ctes = [];
      if (this.kw("WITH")) {
        this.p++;
        if (this.kw("RECURSIVE")) this.p++;
        for (;;) {
          const nameTok = this.tok; this.p++;
          let cols = null;
          if (this.isP("(")) { cols = this.identList(); }
          if (!this.kw("AS")) throw new Error("expected AS in CTE " + nameTok.v);
          this.p++;
          if (this.kw("NOT")) this.p++;
          if (this.kw("MATERIALIZED")) this.p++;
          const open = this.p;
          this.expectP("(");
          let query;
          try {
            query = this.parseQuery();
            this.expectP(")");
          } catch (err) {
            // recover: skip this CTE body, keep analysing the rest of the model
            const close = this.matchParen(open);
            this.p = close + 1;
            query = { type: "opaque" };
            const inner = this.toks.slice(open + 1, close);
            if (inner.length === 1 && inner[0].t === "id" && /^__JX\d+__$/.test(inner[0].v)) this.warn(`CTE "${nameTok.v}" is written by the macro ${inner[0].v}, which only dbt can expand: its columns are unknown. Add target/manifest.json (run dbt compile) to read them`);
            else this.warn(`CTE "${nameTok.v}" could not be read (${String(err.message).slice(0, 200)}); its columns are unknown`);
          }
          ctes.push({ name: nameTok.v, cols, query });
          if (this.isP(",")) { this.p++; continue; }
          break;
        }
      }
      return { type: "query", ctes, body: this.parseSetExpr() };
    }

    identList() { // ( a, b, c ) -> ["a","b","c"]
      const end = this.matchParen(this.p);
      const out = [];
      for (let k = this.p + 1; k < end; k++) { const t = this.toks[k]; if (t.t === "id" || t.t === "qid") out.push(t.v); }
      this.p = end + 1;
      return out;
    }

    parseSetExpr() {
      const parts = [this.parseSelectOrParen()];
      const ops = [];
      while (!this.eof() && this.tok.t === "id" && SETOP.has(this.tok.u)) {
        ops.push(this.tok.u); this.p++;
        if (this.kw("ALL") || this.kw("DISTINCT")) this.p++;
        if (this.kw("BY") && this.kw("NAME", 1)) this.p += 2;
        if (this.eof() || this.isP(")") || this.isP(";")) break; // trailing UNION with its query commented out: harmless, ignored silently
        parts.push(this.parseSelectOrParen());
      }
      return { type: "set", parts, ops };
    }

    parseSelectOrParen() {
      if (this.isP("(")) { this.p++; const q = this.parseQuery(); this.expectP(")"); return q; }
      return this.parseSelect();
    }

    stopHere() { // end of current select clause region
      if (this.eof()) return true;
      const t = this.tok;
      if (t.t === "p" && (t.v === ")" || t.v === ";")) return true;
      if (t.t === "id" && SETOP.has(t.u)) return true;
      return false;
    }

    parseSelect() {
      if (!this.kw("SELECT")) throw new Error(`expected SELECT near "${snippet(this.sql, this.tok ? this.tok.s : 0, (this.tok ? this.tok.s : 0) + 30)}"`);
      this.p++;
      let distinct = false;
      if (this.kw("DISTINCT")) { distinct = true; this.p++; } else if (this.kw("ALL")) this.p++;
      if (this.kw("TOP") && this.at(1) && this.at(1).t === "num") this.p += 2;
      const items = this.parseItems();
      let from = [];
      if (this.kw("FROM")) { this.p++; from = this.parseFrom(); }
      // WHERE / GROUP BY / QUALIFY ... are not needed for column lineage: skip them
      while (!this.stopHere()) this.skipBalanced();
      return { type: "select", distinct, items, from };
    }

    parseItems() {
      const items = [];
      let start = this.p;
      const flush = (end) => { if (end > start) { const it = this.analyzeItem(this.toks.slice(start, end)); if (it) items.push(it); } };
      while (!this.eof()) {
        if (this.stopHere() || this.kw("FROM")) break;
        if (this.isP(",")) { flush(this.p); this.p++; start = this.p; continue; }
        this.skipBalanced();
      }
      flush(this.p);
      return items;
    }

    analyzeItem(toks) {
      const T = toks;
      const isId = (t) => t && (t.t === "id" || t.t === "qid");
      // star forms: *  /  t.*  /  db.t.*
      let starAt = -1;
      if (T[0].t === "op" && T[0].v === "*") starAt = 0;
      else {
        let k = 0;
        while (k + 1 < T.length && isId(T[k]) && T[k + 1].t === "p" && T[k + 1].v === ".") { k += 2; if (T[k] && T[k].t === "op" && T[k].v === "*") { starAt = k; break; } }
      }
      if (starAt >= 0) {
        const qual = starAt >= 2 ? T[starAt - 2].v : null;
        const star = { kind: "star", qualifier: qual, exclude: [], replace: [], rename: {} };
        const rest = T.slice(starAt + 1);
        for (let k = 0; k < rest.length; k++) {
          const u = rest[k].t === "id" ? rest[k].u : "";
          if (u === "EXCLUDE") {
            if (rest[k + 1] && rest[k + 1].v === "(") { let d = 0; for (k = k + 1; k < rest.length; k++) { if (rest[k].v === "(") d++; else if (rest[k].v === ")") { d--; if (d === 0) break; } else if (isId(rest[k])) star.exclude.push(rest[k].v.toLowerCase()); } }
            else if (isId(rest[k + 1])) star.exclude.push(rest[k + 1].v.toLowerCase());
          } else if (u === "RENAME") {
            const ids = []; let d = 0;
            for (k = k + 1; k < rest.length; k++) { if (rest[k].v === "(") d++; else if (rest[k].v === ")") { d--; if (d <= 0) break; } else if (isId(rest[k]) && rest[k].u !== "AS") ids.push(rest[k].v.toLowerCase()); }
            for (let q = 0; q + 1 < ids.length; q += 2) star.rename[ids[q]] = ids[q + 1];
          } else if (u === "REPLACE") {
            // (expr AS name, ...)
            let d = 0, cur = [];
            const flushRep = () => { const a = cur.findIndex((x, ix) => x.t === "id" && x.u === "AS" && ix === cur.length - 2); if (a >= 0) star.replace.push({ name: cur[cur.length - 1].v.toLowerCase(), toks: cur.slice(0, a) }); cur = []; };
            for (k = k + 1; k < rest.length; k++) {
              const t = rest[k];
              if (t.v === "(" && t.t === "p") { d++; if (d === 1) continue; }
              else if (t.v === ")" && t.t === "p") { d--; if (d === 0) { flushRep(); break; } }
              else if (t.v === "," && t.t === "p" && d === 1) { flushRep(); continue; }
              cur.push(t);
            }
          }
        }
        return star;
      }
      // alias detection
      let alias = null, aliasQuoted = false, exprToks = T;
      const n = T.length;
      if (n >= 3 && T[n - 2].t === "id" && T[n - 2].u === "AS" && isId(T[n - 1])) {
        alias = T[n - 1].v; aliasQuoted = T[n - 1].t === "qid"; exprToks = T.slice(0, n - 2);
      } else if (n >= 2 && isId(T[n - 1]) && !(T[n - 1].t === "id" && NOT_ITEM_ALIAS.has(T[n - 1].u))) {
        const prev = T[n - 2];
        const prevOk = prev.t === "str" || prev.t === "num" || prev.t === "qid" || (prev.t === "p" && prev.v === ")") ||
          (prev.t === "id" && !NOT_ITEM_ALIAS.has(prev.u)) || (prev.t === "id" && (prev.u === "END" || prev.u === "NULL" || prev.u === "TRUE" || prev.u === "FALSE"));
        const prevDot = prev.t === "p" && prev.v === ".";
        if (prevOk && !prevDot) { alias = T[n - 1].v; aliasQuoted = T[n - 1].t === "qid"; exprToks = T.slice(0, n - 1); }
      }
      return { kind: "expr", toks: exprToks, alias, aliasQuoted };
    }

    isJoinStart(k) {
      const t = this.at(k);
      if (!t || t.t !== "id" || !JOINW.has(t.u)) return false;
      if (t.u === "JOIN") return true;
      const nx = this.at(k + 1);
      if (nx && nx.t === "p" && nx.v === "(") return false;
      for (let j = 1; j <= 3; j++) if (this.kw("JOIN", k + j)) return true;
      return false;
    }

    parseFrom() {
      const out = [];
      this.parseFactor(out, null);
      for (;;) {
        if (this.isP(",")) { this.p++; this.parseFactor(out, { type: "cross" }); continue; }
        if (this.isJoinStart(0)) {
          const words = [];
          while (!this.kw("JOIN")) { words.push(this.tok.u); this.p++; }
          this.p++;
          const type = (words.find((w) => ["LEFT", "RIGHT", "FULL", "INNER", "CROSS", "NATURAL", "ASOF"].includes(w)) || "INNER").toLowerCase();
          const join = { type, on: null, using: null };
          const before = out.length;
          this.parseFactor(out, join);
          // MATCH_CONDITION / ON / USING (possibly repeated for nested joins)
          while (this.kw("ON") || this.kw("USING") || this.kw("MATCH_CONDITION")) {
            if (this.kw("USING")) { this.p++; join.using = this.identList(); }
            else if (this.kw("MATCH_CONDITION")) { this.p++; this.skipBalanced(); }
            else { this.p++; join.on = this.collectOn(); }
          }
          void before;
          continue;
        }
        break;
      }
      return out;
    }

    collectOn() {
      const start = this.p;
      while (!this.eof()) {
        const t = this.tok;
        if (this.stopHere()) break;
        if (t.t === "p" && t.v === ",") break;
        if (t.t === "id" && (CLAUSE.has(t.u) && t.u !== "FOR")) break;
        if (this.isJoinStart(0)) break;
        this.skipBalanced();
      }
      return this.toks.slice(start, this.p);
    }

    parseAlias() {
      let alias = null;
      if (this.kw("AS")) { this.p++; if (this.tok && (this.tok.t === "id" || this.tok.t === "qid")) { alias = this.tok.v; this.p++; } }
      else if (this.tok && (this.tok.t === "qid" || (this.tok.t === "id" && !NOT_ALIAS.has(this.tok.u)))) { alias = this.tok.v; this.p++; }
      if (this.isP("(") && alias) this.skipBalanced(); // column alias list
      // modifiers we do not interpret
      while (this.tok && this.tok.t === "id" && ["TABLESAMPLE", "SAMPLE", "AT", "BEFORE", "CHANGES", "PIVOT", "UNPIVOT"].includes(this.tok.u) && this.isP("(", 1)) {
        if (["PIVOT", "UNPIVOT"].includes(this.tok.u)) this.warn(this.tok.u + " is not interpreted: columns created by it are unknown");
        this.p++; this.skipBalanced();
        if (!alias && this.tok && (this.tok.t === "id" && !NOT_ALIAS.has(this.tok.u))) { alias = this.tok.v; this.p++; }
      }
      return alias;
    }

    parseFactor(out, join) {
      if (this.kw("LATERAL")) this.p++;
      if (this.isP("(")) {
        if (this.kw("SELECT", 1) || this.kw("WITH", 1)) {
          this.p++; const query = this.parseQuery(); this.expectP(")");
          out.push({ kind: "subquery", query, alias: this.parseAlias(), join });
        } else {
          this.p++;
          const inner = this.parseFrom();
          this.expectP(")");
          if (inner.length) { inner[0].join = inner[0].join || join; }
          inner.forEach((x) => out.push(x));
          this.parseAlias();
        }
        return;
      }
      const t = this.tok;
      if (!t || !(t.t === "id" || t.t === "qid")) throw new Error("unexpected token in FROM near " + snippet(this.sql, t ? t.s : 0, (t ? t.s : 0) + 30));
      if (t.t === "id" && this.isP("(", 1) && !t.v.startsWith("__")) {
        const name = t.v; const start = this.p + 1; const end = this.matchParen(this.p + 1);
        this.p = end + 1;
        out.push({ kind: "func", name, args: this.toks.slice(start + 1, end), alias: this.parseAlias(), join });
        return;
      }
      const parts = [t.v]; this.p++;
      while (this.isP(".") && this.at(1) && (this.at(1).t === "id" || this.at(1).t === "qid")) { parts.push(this.at(1).v); this.p += 2; }
      out.push({ kind: "table", parts, alias: this.parseAlias(), join });
    }
  }

  function parse(raw, canon) {
    const { sql, info } = preprocess(raw, canon);
    const toks = tokenize(sql);
    const out = { sql, info, tokens: toks, ast: null, warnings: info.warnings.slice(), error: null };
    let ps = null;
    try {
      ps = new Parser(sql, toks);
      const q = ps.parseQuery();
      while (ps.isP(";")) ps.p++;
      if (!ps.eof()) ps.warn("Extra SQL after the main query was ignored (if/else branches or several statements)");
      out.ast = q;
      ps.warnings.forEach((w) => out.warnings.push(w));
    } catch (e) {
      // recovery: stray text before the first SELECT/WITH (leftovers of jinja blocks, macro calls): skip it and retry
      const first = toks.findIndex((t) => t.t === "id" && (t.u === "SELECT" || t.u === "WITH"));
      let done = false;
      if (first > 0) {
        try {
          const ps2 = new Parser(sql, toks.slice(first));
          const q = ps2.parseQuery();
          while (ps2.isP(";")) ps2.p++;
          if (!ps2.eof()) ps2.warn("Extra SQL after the main query was ignored (if/else branches or several statements)");
          out.ast = q; out.tokens = toks.slice(first);
          ps2.warnings.forEach((w) => out.warnings.push(w));
          done = true;
        } catch (e2) { /* keep the original error below */ }
      }
      if (!done) {
        out.error = e.message;
        if (ps) ps.warnings.forEach((w) => out.warnings.push(w));
        out.warnings.push("SQL could not be fully parsed: " + e.message + (e.message.indexOf("near") < 0 ? "" : " [context: ..." + snippet(sql.replace(/\s+/g, " "), (toks[Math.min(ps ? ps.p : 0, toks.length - 1)] || { s: 0 }).s - 60, ((toks[Math.min(ps ? ps.p : 0, toks.length - 1)] || { s: 0 }).s) + 20) + "...]"));
      }
    }
    out.warnings = out.warnings.map((w) => restorePlaceholders(w, info)); // never show __JX0__ & co to a person
    return out;
  }

  const api = { preprocess, tokenize, parse, Parser, restorePlaceholders, unrollLoops, colName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.sql = api;
})(typeof window !== "undefined" ? window : globalThis);
