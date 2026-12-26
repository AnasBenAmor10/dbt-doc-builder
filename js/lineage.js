/* Column-level lineage for ONE dbt model: turns the parsed SELECT into, for each output column,
   the list of upstream columns (model.column or source.column) it is built from. CTEs, subqueries,
   joins, UNION, window functions, SELECT * (with EXCLUDE / REPLACE / RENAME) and macros are handled. */
(function (root) {
  "use strict";
  const SQL = (root.DbtDoc && root.DbtDoc.sql) || require("./sql.js");
  const Parser = SQL.Parser;
  const colName = SQL.colName;

  const AGG = new Set(["SUM", "COUNT", "AVG", "MIN", "MAX", "MEDIAN", "LISTAGG", "ARRAY_AGG", "OBJECT_AGG", "STDDEV", "STDDEV_POP", "STDDEV_SAMP", "VARIANCE", "VAR_POP", "VAR_SAMP", "ANY_VALUE", "BOOLOR_AGG", "BOOLAND_AGG", "COUNT_IF", "APPROX_COUNT_DISTINCT", "MODE", "PERCENTILE_CONT", "PERCENTILE_DISC", "HLL", "BITAND_AGG", "BITOR_AGG", "STRING_AGG", "ARRAYAGG", "MIN_BY", "MAX_BY"]);
  const DATEPART_FN = new Set(["DATEADD", "DATEDIFF", "DATE_TRUNC", "TIMESTAMPADD", "TIMESTAMPDIFF", "EXTRACT", "DATE_PART", "DATEPART", "TIMEADD", "TIMEDIFF", "LAST_DAY", "TRUNC", "TIME_SLICE", "DAYNAME", "MONTHNAME"]);
  const DATEPARTS = new Set(["YEAR", "YEARS", "YY", "YYYY", "QUARTER", "QUARTERS", "MONTH", "MONTHS", "MON", "WEEK", "WEEKS", "DAY", "DAYS", "DD", "HOUR", "HOURS", "HH", "MINUTE", "MINUTES", "MI", "SECOND", "SECONDS", "SS", "MILLISECOND", "MICROSECOND", "NANOSECOND", "EPOCH", "EPOCH_SECOND", "DOW", "DOY", "DAYOFWEEK", "DAYOFYEAR", "WEEKOFYEAR", "YEAROFWEEK", "TIMEZONE_HOUR"]);
  const RESERVED = new Set(["CASE", "WHEN", "THEN", "ELSE", "END", "AND", "OR", "NOT", "IN", "IS", "NULL", "LIKE", "ILIKE", "RLIKE", "REGEXP", "BETWEEN", "OVER", "PARTITION", "BY", "ORDER", "ROWS", "RANGE", "UNBOUNDED", "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "DISTINCT", "AS", "FILTER", "WITHIN", "GROUP", "TRUE", "FALSE", "INTERVAL", "ASC", "DESC", "NULLS", "FIRST", "LAST", "ESCAPE", "ALL", "ANY", "SOME", "EXISTS", "IGNORE", "RESPECT", "COLLATE", "SIMILAR", "TO", "FROM", "FOR", "USING", "WITHOUT", "ZONE", "LATERAL", "EXCLUDE", "REPLACE", "RENAME"]);
  const NILADIC = new Set(["CURRENT_DATE", "CURRENT_TIMESTAMP", "CURRENT_TIME", "LOCALTIMESTAMP", "LOCALTIME", "SYSDATE", "CURRENT_USER", "CURRENT_ROLE", "CURRENT_DATABASE", "CURRENT_SCHEMA", "CURRENT_WAREHOUSE", "CURRENT_REGION", "CURRENT_VERSION"]);
  const STRONG_KINDS = new Set(["aggregation", "window", "expression", "cast", "macro", "subquery", "constant", "flatten"]);
  const FLATTEN_COLS = ["seq", "key", "path", "index", "value", "this"];

  const key = (d) => d.rel + "|" + d.col;
  function uniq(deps) { const seen = new Set(), out = []; deps.forEach((d) => { const k = key(d); if (!seen.has(k)) { seen.add(k); out.push(d); } else if (d.ambiguous) { /* keep first */ } }); return out; }
  const lc = (s) => String(s).toLowerCase();

  const restore = (text, info) => SQL.restorePlaceholders(text, info);

  /**
   * parsed: result of sql.parse(raw)
   * ctx: { columnsOf(relId) -> {cols:Set<string>|null, starBases:string[]}, noteColumn(relId, col) }
   */
  function analyzeModel(parsed, ctx) {
    const info = parsed.info;
    const sql = parsed.sql;
    const out = { columns: [], starBases: [], joins: [], warnings: [], unresolved: [] };
    if (!parsed.ast) return out;

    const loopJx = (v) => { const m = String(v).match(/__JX(\d+)__/g); return !!m && m.some((x) => { const j = info.jx[+x.slice(4, -2)]; return j && j.loopVar; }); };
    const textOf = (toks) => (toks.length ? restore(sql.slice(toks[0].s, toks[toks.length - 1].e).replace(/\s+/g, " ").trim(), info) : "");
    const unresolved = new Set();

    /* ---------------------------------------------------------- environments */
    const newEnv = (parent, outer) => ({ parent, outer: outer || null, ctes: new Map() });
    function findCte(env, name) { for (let e = env; e; e = e.parent) { if (e.ctes.has(name)) return e.ctes.get(name); } return null; }

    /* --------------------------------------------------------------- queries */
    function evalQuery(q, env) {
      if (q.type === "opaque") return { cols: [], starBases: [], bases: [], opaque: true };
      const e2 = newEnv(env, env && env.outer);
      q.ctes.forEach((c) => {
        const lname = lc(c.name);
        e2.ctes.set(lname, { cols: [], starBases: [] }); // allows (rare) recursive references
        let res = evalQuery(c.query, e2);
        if (c.cols && c.cols.length) res = { ...res, cols: res.cols.map((col, i) => ({ ...col, name: c.cols[i] ? lc(c.cols[i]) : col.name })) };
        e2.ctes.set(lname, res);
      });
      return evalSet(q.body, e2);
    }

    function evalSet(set, env) {
      const results = set.parts.map((p) => (p.type === "query" ? evalQuery(p, env) : evalSelect(p, env)));
      if (results.length === 1) return results[0];
      const first = results[0];
      const cols = first.cols.map((c, i) => {
        const deps = []; let expr = c.expr;
        results.forEach((r) => { if (r.cols[i]) deps.push(...r.cols[i].deps); });
        const branches = results.map((r) => (r.cols[i] ? { expr: r.cols[i].expr, kind: r.cols[i].kind, deps: r.cols[i].deps.map((d) => ({ rel: d.rel, col: d.col })) } : null)).filter(Boolean);
        const missing = [].concat(...results.map((r) => (r.cols[i] && r.cols[i].missing) || []));
        return { name: c.name, deps: uniq(deps), expr: expr, kind: "union", dataType: c.dataType, branches, missing: missing.length ? missing : undefined };
      });
      const starBases = []; results.forEach((r) => r.starBases.forEach((b) => { if (!starBases.includes(b)) starBases.push(b); }));
      const bases = []; results.forEach((r) => (r.bases || []).forEach((b) => { if (!bases.includes(b)) bases.push(b); }));
      return { cols, starBases, bases };
    }

    /* ---------------------------------------------------------------- SELECT */
    function resolveTable(parts, env) {
      if (parts.length === 1) {
        const c = findCte(env, lc(parts[0]));
        if (c) return { type: "derived", res: c, label: parts[0] };
        const ph = info.placeholders[parts[0]];
        if (ph && ph.kind === "ref") return { type: "base", id: "model:" + ph.name, label: ph.name };
        if (ph && ph.kind === "source") return { type: "base", id: `source:${ph.source}.${ph.table}`, label: `${ph.source}.${ph.table}` };
        if (parts[0] === "__THIS__") return { type: "base", id: "this", label: "this" };
      }
      return { type: "base", id: "ext:" + parts.join(".").toLowerCase(), label: parts.join(".") };
    }

    function evalSelect(sel, env) {
      const scope = [];
      sel.from.forEach((f) => {
        let rel, names = [];
        if (f.kind === "table") {
          rel = resolveTable(f.parts, env);
          names.push(lc(rel.label.split(".").pop()));
          if (f.parts.length === 1) names.push(lc(f.parts[0]));
        } else if (f.kind === "subquery") {
          const res = evalQuery(f.query, newEnv(env, scope));
          rel = { type: "derived", res, label: f.alias || "(subquery)" };
        } else {
          // table functions: FLATTEN & co
          const argDeps = scanExpr(f.args, scope, env, {}).deps;
          const isFlatten = /^flatten$/i.test(f.name);
          const cols = isFlatten ? FLATTEN_COLS.map((n) => ({ name: n, deps: argDeps, expr: `FLATTEN(${textOf(f.args)})`, kind: "flatten" })) : [];
          rel = { type: "derived", res: { cols, starBases: [], opaque: !isFlatten }, label: f.alias || f.name };
          if (!isFlatten) out.warnings.push(`Table function ${f.name}() is not interpreted; columns it returns are unknown`);
        }
        if (f.alias) names.push(lc(f.alias));
        scope.push({ names: new Set(names), rel, entry: f });
      });

      // base relations (models, sources, external tables) this SELECT reads its rows from, through CTEs and subqueries
      const bases = [];
      scope.forEach((s) => entryBases(s).forEach((b) => { if (!bases.includes(b)) bases.push(b); }));

      // joins -> relationships
      scope.forEach((s) => {
        const j = s.entry.join;
        if (!j) return;
        if (j.on && j.on.length) extractJoin(j, s, scope, env);
        else if (j.using && j.using.length) j.using.forEach((c) => out.joins.push({ type: j.type, table: s.rel.label || s.rel.id, left: { text: c, deps: [] }, right: { text: c, deps: [] }, using: true, rawOn: `USING (${j.using.join(", ")})` }));
      });

      const cols = [];
      const starBases = [];
      const seen = new Set();
      const pushCol = (c) => { if (seen.has(c.name)) return; seen.add(c.name); cols.push(c); };

      sel.items.forEach((item, idx) => {
        if (item.kind === "star") {
          expandStar(item, scope, env).forEach((x) => { if (x.starBase) { if (!starBases.includes(x.starBase)) starBases.push(x.starBase); } else pushCol(x); });
          return;
        }
        const ex = scanExpr(item.toks, scope, env, { select: true });
        let name = item.alias ? (/__JX\d+__/.test(item.alias) ? restoreName(item.alias) : colName(item.alias, item.aliasQuoted)) : null;
        let dynamic = false;
        if (item.alias && /__JX\d+__/.test(item.alias)) { dynamic = true; }
        if (!name && ex.loopName) { name = restoreName(ex.loopName); dynamic = true; } // order_payments.{{ payment_method }}_amount in a loop dbt alone can expand
        if (!name) {
          name = ex.simple ? colName(ex.simple, ex.simpleQuoted) : `_expr_${idx + 1}`;
        }
        let kind = ex.kind;
        if (kind === "direct" && ex.innerKind) kind = ex.innerKind; // read through a CTE or subquery: keep what was done there (sum, window, cast...)
        if (kind === "direct" && item.alias && name !== colName(ex.simple || "", ex.simpleQuoted)) kind = "rename";
        // read through a CTE or subquery: the value is copied as is, but if the name differs from every column it comes from, it is a rename
        if (kind === "direct" && ex.deps.length && ex.deps.every((d) => d.col !== name)) kind = "rename";
        if (ex.missing && ex.missing.length && !ex.deps.length) kind = "broken"; // every column it reads is missing from its input (removed or renamed upstream)
        pushCol({ name, deps: ex.deps, expr: textOf(item.toks), kind, dataType: ex.dataType, dynamic, inner: ex.inner && ex.inner.length ? ex.inner : undefined, missing: ex.missing && ex.missing.length ? ex.missing : undefined });
      });
      return { cols, starBases, bases };
    }

    function entryBases(entry) {
      if (entry.rel.type === "base") return entry.rel.id === "this" ? [] : [entry.rel.id];
      return (entry.rel.res && entry.rel.res.bases) || [];
    }

    function restoreName(n) { return restore(n, info); }

    function entryColumns(entry) { // known column names of a scope entry, or null
      if (entry.rel.type === "base") { const c = ctx.columnsOf(entry.rel.id); return c && c.cols ? c.cols : null; }
      return null;
    }

    function expandStar(item, scope, env) {
      const res = [];
      const entries = item.qualifier ? scope.filter((s) => s.names.has(lc(item.qualifier))) : scope;
      const excl = new Set(item.exclude);
      const repl = {}; item.replace.forEach((r) => { repl[r.name] = r; });
      entries.forEach((s) => {
        let names = [];
        if (s.rel.type === "base") {
          const info2 = ctx.columnsOf(s.rel.id) || { cols: null, starBases: [] };
          if (info2.cols) names = [...info2.cols];
          if (!info2.cols || info2.partial || (info2.starBases && info2.starBases.length)) res.push({ starBase: s.rel.id });
        } else {
          names = s.rel.res.cols.map((c) => c.name);
          (s.rel.res.starBases || []).forEach((b) => res.push({ starBase: b }));
          if (s.rel.res.opaque) out.warnings.push(`SELECT * over "${s.rel.label}": its columns are unknown (unreadable CTE or table function)`);
        }
        names.forEach((n) => {
          if (excl.has(n)) return;
          const outName = item.rename[n] || n;
          if (repl[n]) {
            const ex = scanExpr(repl[n].toks, scope, env, {});
            res.push({ name: outName, deps: ex.deps, expr: textOf(repl[n].toks), kind: ex.kind === "direct" ? (ex.innerKind || "rename") : ex.kind, missing: ex.missing && ex.missing.length ? ex.missing : undefined });
          } else {
            const src = s.rel.type === "derived" ? s.rel.res.cols.find((c) => c.name === n) : null;
            res.push({ name: outName, deps: depsFromEntry(s, n), expr: src && src.expr && src.expr !== "*" ? src.expr : "*", kind: src && src.kind ? src.kind : "direct", dataType: src && src.dataType, fromStar: true, missing: src && src.missing });
          }
        });
      });
      return res;
    }

    /* ----------------------------------------------------- column resolution */
    function entryHas(entry, name) {
      if (entry.rel.type === "base") { const c = ctx.columnsOf(entry.rel.id); return !!(c && c.cols && c.cols.has(name)); }
      return entry.rel.res.cols.some((c) => c.name === name);
    }
    function entryOpen(entry) {
      if (entry.rel.type === "base") { const c = ctx.columnsOf(entry.rel.id); return !c || !c.cols || !!c.partial || (c.starBases && c.starBases.length > 0); }
      return (entry.rel.res.starBases && entry.rel.res.starBases.length > 0) || !!entry.rel.res.opaque;
    }
    let lastInnerKind = null; // kind of the CTE / subquery column read by the last resolved reference
    let missAcc = null; // references of the expression being scanned that match no column of the inputs (a removed or renamed column)
    let innerAcc = null; // columns of inner queries (CTEs, subqueries) read by the expression being scanned: kept to explain what happens inside a model
    function depsFromEntry(entry, name) {
      if (entry.rel.type === "base") {
        ctx.noteColumn(entry.rel.id, name);
        return [{ rel: entry.rel.id, col: name }];
      }
      const c = entry.rel.res.cols.find((x) => x.name === name);
      if (c) lastInnerKind = c.kind;
      if (c && c.missing && missAcc) missAcc.push(...c.missing);
      if (c && innerAcc && (c.branches || c.inner || c.kind !== "direct")) innerAcc.push({ name: c.name, kind: c.kind, expr: c.expr, branches: c.branches, inner: c.inner });
      if (c) return c.deps.slice();
      const bases = entry.rel.res.starBases || [];
      bases.forEach((b) => ctx.noteColumn(b, name));
      return bases.map((b) => ({ rel: b, col: name, ambiguous: bases.length > 1 || undefined }));
    }

    const unresolvedWhy = new Map();
    let refHits = 0; // number of column references that were matched to an input (even if that input column has no deps, e.g. count(*))
    function resolveCol(qualifier, rawName, scope, env, quoted) {
      const name = colName(rawName, quoted);
      const tryScope = (sc) => {
        if (qualifier) {
          const q = lc(qualifier);
          const e = sc.find((s) => s.names.has(q));
          if (!e) return null;
          if (entryHas(e, name) || entryOpen(e)) return depsFromEntry(e, name);
          return null;
        }
        const known = sc.filter((s) => entryHas(s, name));
        if (known.length === 1) return depsFromEntry(known[0], name);
        if (known.length > 1) return uniq([].concat(...known.map((e) => depsFromEntry(e, name).map((d) => ({ ...d, ambiguous: true })))));
        const open = sc.filter((s) => entryOpen(s) && !(s.rel.type === "derived" && !(s.rel.res.starBases || []).length && !s.rel.res.opaque));
        if (open.length === 1) return depsFromEntry(open[0], name);
        if (open.length > 1) return uniq([].concat(...open.map((e) => depsFromEntry(e, name).map((d) => ({ ...d, ambiguous: true })))));
        return null;
      };
      let r = tryScope(scope);
      for (let e = env; r === null && e; e = e.parent) if (e.outer) r = tryScope(e.outer);
      if (r === null && qualifier) { // unknown qualifier (db-qualified name, wrong alias, name coming from a macro): when only one input could be meant, use it
        const lone = scope.length === 1 ? scope[0] : null;
        const ext = scope.filter((x) => x.rel.type === "base" && /^ext:/.test(x.rel.id));
        const pick = lone || (ext.length === 1 ? ext[0] : null);
        if (pick && (entryHas(pick, name) || entryOpen(pick))) r = depsFromEntry(pick, name);
      }
      if (r === null) {
        if (missAcc) {
          const pool = qualifier ? scope.filter((s) => s.names.has(lc(qualifier))) : scope;
          const inputs = []; pool.forEach((s) => entryBases(s).forEach((b) => { if (!inputs.includes(b)) inputs.push(b); }));
          missAcc.push({ ref: restore((qualifier ? qualifier + "." : "") + rawName, info), col: name, inputs });
        }
        unresolved.add(restore((qualifier ? qualifier + "." : "") + rawName, info));
        const names = scope.map((x) => [...x.names].filter((n) => !/^__/.test(n)).join("/") || x.rel.label).filter(Boolean).join(", ");
        if (!unresolvedWhy.has(qualifier ? lc(qualifier) : "(no qualifier)")) unresolvedWhy.set(qualifier ? lc(qualifier) : "(no qualifier)", names);
        return [];
      }
      refHits++;
      return r;
    }

    /* ------------------------------------------------------ expression scan */
    function matchParenIn(toks, i) {
      let d = 0;
      for (let k = i; k < toks.length; k++) {
        if (toks[k].t === "p" && toks[k].v === "(") d++;
        else if (toks[k].t === "p" && toks[k].v === ")") { d--; if (d === 0) return k; }
      }
      return toks.length - 1;
    }
    const isIdTok = (t) => t && (t.t === "id" || t.t === "qid");

    function scanExpr(toks, scope, env, opts) {
      const prev = innerAcc, prevMiss = missAcc; innerAcc = []; missAcc = [];
      try {
        const r = scanExprCore(toks, scope, env, opts); const seenI = new Set(); r.inner = innerAcc.filter((x) => { const k = x.name + "|" + x.expr; if (seenI.has(k)) return false; seenI.add(k); return true; });
        const seenM = new Set(); r.missing = missAcc.filter((x) => { if (seenM.has(x.ref)) return false; seenM.add(x.ref); return true; });
        return r;
      } finally { innerAcc = prev; missAcc = prevMiss; }
    }
    function scanExprCore(toks, scope, env, opts) {
      const deps = [];
      const hits0 = refHits;
      const flags = { agg: false, window: false, macro: false, subquery: false, cast: false, fn: 0, caseExpr: false };
      const stack = [];
      let simple = null, simpleQuoted = false, loopName = null;
      let dataType = null;
      lastInnerKind = null;

      // simple "a.b" / "b" column?
      const chain = toks.length > 0 && toks.every((t, i) => (i % 2 === 0 ? isIdTok(t) : t.t === "p" && t.v === ".")) && toks.length % 2 === 1;
      if (chain && !/^__(JX|REF|SRC|THIS)/.test(toks[toks.length - 1].v) && !loopJx(toks[toks.length - 1].v)) { simple = toks[toks.length - 1].v; simpleQuoted = toks[toks.length - 1].t === "qid"; }
      if (chain && loopJx(toks[toks.length - 1].v)) loopName = toks[toks.length - 1].v;

      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        const prev = toks[i - 1];
        if (t.t === "p" && t.v === "(") {
          if (toks[i + 1] && toks[i + 1].t === "id" && (toks[i + 1].u === "SELECT" || toks[i + 1].u === "WITH")) {
            const j = matchParenIn(toks, i);
            try {
              const sub = new Parser("", toks.slice(i + 1, j)).parseQuery();
              const res = evalQuery(sub, newEnv(env, scope));
              res.cols.forEach((c) => deps.push(...c.deps));
              flags.subquery = true;
            } catch (e) { out.warnings.push("Subquery inside an expression was not parsed: " + e.message); }
            i = j; continue;
          }
          stack.push(prev && prev.t === "id" && !RESERVED.has(prev.u) ? prev.u : "");
          continue;
        }
        if (t.t === "p" && t.v === ")") { stack.pop(); continue; }
        if (t.t === "op" && t.v === "::") {
          flags.cast = true;
          let k = i + 1;
          while (isIdTok(toks[k]) || (toks[k] && toks[k].t === "p" && toks[k].v === "." )) k++;
          if (toks[k] && toks[k].t === "p" && toks[k].v === "(") k = matchParenIn(toks, k) + 1;
          if (stack.length === 0) dataType = textOf(toks.slice(i + 1, k));
          i = k - 1; continue;
        }
        if (t.t === "op" && t.v === ":" && isIdTok(toks[i + 1])) { // Snowflake JSON path  col:a.b[0]
          let k = i + 1;
          while (k < toks.length && (isIdTok(toks[k]) || (toks[k].t === "p" && toks[k].v === ".") || (toks[k].t === "op" && (toks[k].v === "[" || toks[k].v === "]")) || toks[k].t === "num" || toks[k].t === "str")) k++;
          i = k - 1; continue;
        }
        if (t.t !== "id" && t.t !== "qid") continue;
        if (t.t === "id") {
          if (RESERVED.has(t.u) || NILADIC.has(t.u)) {
            if (t.u === "OVER") flags.window = true;
            if (t.u === "CASE") flags.caseExpr = true;
            if (t.u === "AS" && stack.length && /^(CAST|TRY_CAST|TO_[A-Z]+)$/.test(stack[stack.length - 1])) { // cast( x AS type ): skip the type
              let d = 0, k = i + 1;
              for (; k < toks.length; k++) { if (toks[k].v === "(" && toks[k].t === "p") d++; else if (toks[k].v === ")" && toks[k].t === "p") { if (d === 0) break; d--; } }
              if (stack.length === 1) dataType = textOf(toks.slice(i + 1, k));
              i = k - 1;
            }
            continue;
          }
          if (toks[i + 1] && toks[i + 1].t === "op" && toks[i + 1].v === "=>") continue; // named argument
          if (toks[i + 1] && toks[i + 1].t === "p" && toks[i + 1].v === "(") { // function call
            if (AGG.has(t.u)) flags.agg = true;
            if (t.u === "CAST" || t.u === "TRY_CAST") flags.cast = true; else flags.fn++;
            if (DATEPART_FN.has(t.u) && toks[i + 2] && toks[i + 2].t === "id" && DATEPARTS.has(toks[i + 2].u) && toks[i + 3] && (toks[i + 3].v === "," || (toks[i + 3].t === "id" && toks[i + 3].u === "FROM"))) i += 2;
            continue;
          }
        }
        // identifier (possibly qualified)
        const parts = [t];
        let k = i;
        while (toks[k + 1] && toks[k + 1].t === "p" && toks[k + 1].v === "." && isIdTok(toks[k + 2])) { parts.push(toks[k + 2]); k += 2; }
        if (toks[k + 1] && toks[k + 1].t === "p" && toks[k + 1].v === ".") { i = k + 1; continue; } // t.*  inside count(t.*)
        if (toks[k + 1] && toks[k + 1].t === "p" && toks[k + 1].v === "(") { i = k; continue; } // schema.function(
        i = k;
        const last = parts[parts.length - 1];
        const qual = parts.length >= 2 ? parts[parts.length - 2].v : null;
        if (/^__JX\d+__$/.test(last.v)) {
          flags.macro = true;
          const jx = info.jx[+last.v.slice(4, -2)];
          if (jx) jx.strings.forEach((s) => { const r = resolveSilently(s, scope, env); if (r) { deps.push(...r); refHits++; } });
          continue;
        }
        if (/^__(REF|SRC)__/.test(last.v) || last.v === "__THIS__") continue;
        if (loopJx(last.v)) { flags.loop = true; continue; } // a column whose name comes from a Jinja loop variable: unknown without dbt
        deps.push(...resolveCol(qual, last.v, scope, env, last.t === "qid"));
      }

      // count(*), count(1), row_number() over (): no column is read, but the value depends on the rows of the inputs.
      // Keep a table-level dependency ("*") on each relation the rows come from, so impact analysis finds these columns.
      if ((flags.agg || flags.window) && !deps.length && refHits === hits0 && !(missAcc && missAcc.length)) {
        const seenB = new Set();
        scope.forEach((s) => entryBases(s).forEach((b) => { if (!seenB.has(b)) { seenB.add(b); deps.push({ rel: b, col: "*", rows: true }); } }));
      }

      let kind;
      if (simple) kind = "direct";
      else if (flags.window) kind = "window";
      else if (flags.agg) kind = "aggregation";
      else if (flags.macro) kind = "macro";
      else if (flags.subquery) kind = "subquery";
      else if (!deps.length && refHits === hits0) kind = "constant";
      else if (!deps.length) kind = "expression";
      else if (flags.cast && !flags.fn && !flags.caseExpr && uniq(deps).length === 1) kind = "cast";
      else kind = "expression";
      // a plain copy of a CTE / subquery column keeps the kind it has there (a sum stays an aggregation)
      const innerKind = simple && lastInnerKind && STRONG_KINDS.has(lastInnerKind) ? lastInnerKind : null;
      return { deps: uniq(deps), kind, simple, simpleQuoted, dataType, loopName, innerKind };
    }

    function resolveSilently(text, scope, env) { // used for macro string arguments ("col" or "alias.col"): only accept real columns
      const bits = text.split(".");
      const name = lc(bits[bits.length - 1]);
      const qual = bits.length > 1 ? lc(bits[bits.length - 2]) : null;
      const pool = qual ? scope.filter((s) => s.names.has(qual)) : scope;
      const known = pool.filter((s) => entryHas(s, name));
      if (known.length) return resolveCol(qual, bits[bits.length - 1], scope, env);
      // 'day', 'month'... are date parts given to date macros (dbt.date_trunc('day', 'opened_at')), not columns
      if (!qual && DATEPARTS.has(name.toUpperCase())) return null;
      if (pool.length === 1 && entryOpen(pool[0])) return depsFromEntry(pool[0], name);
      return null;
    }

    /* -------------------------------------------------------------- joins */
    function extractJoin(j, joined, scope, env) {
      // split ON into conjuncts at AND (depth 0), then "left = right"
      const conj = []; let cur = [], d = 0;
      j.on.forEach((t) => {
        if (t.t === "p" && t.v === "(") d++;
        if (t.t === "p" && t.v === ")") d--;
        if (d === 0 && t.t === "id" && t.u === "AND") { conj.push(cur); cur = []; return; }
        cur.push(t);
      });
      conj.push(cur);
      conj.forEach((c) => {
        let dd = 0, eq = -1;
        for (let i = 0; i < c.length; i++) {
          if (c[i].v === "(" && c[i].t === "p") dd++;
          else if (c[i].v === ")" && c[i].t === "p") dd--;
          else if (dd === 0 && c[i].t === "op" && (c[i].v === "=" || c[i].v === "==")) { eq = i; break; }
        }
        if (eq <= 0) return;
        const L = c.slice(0, eq), R = c.slice(eq + 1);
        const lx = scanExpr(L, scope, env, {}), rx = scanExpr(R, scope, env, {});
        if (!lx.deps.length || !rx.deps.length) return;
        out.joins.push({ type: j.type, table: joined.rel.label || joined.rel.id, aliases: [...joined.names], left: { text: textOf(L), deps: lx.deps }, right: { text: textOf(R), deps: rx.deps }, rawOn: textOf(j.on) });
      });
    }

    /* ---------------------------------------------------------------- run */
    const top = evalQuery(parsed.ast, newEnv(null, null));
    out.columns = top.cols;
    out.starBases = top.starBases;
    out.unresolved = [...unresolved];
    if (unresolved.size) out.warnings.push(`${unresolved.size} column reference(s) could not be matched to an input (e.g. ${[...unresolved].slice(0, 3).join(", ")}). Name(s) not found among the inputs of that SELECT: ${[...unresolvedWhy].slice(0, 3).map(([q, n]) => `${q} (inputs: ${n || "none"})`).join("; ")}`);
    return out;
  }

  const api = { analyzeModel, restore };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.lineage = api;
})(typeof window !== "undefined" ? window : globalThis);
