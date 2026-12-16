// Old/new code comparison. Run: node tests/codediff.js
["yaml", "sql", "lineage", "manifest", "project", "diff"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project, D = globalThis.DbtDoc.diff;
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const r = D.lineDiff("select\n  a,\n  b\nfrom t", "select\n  a,\n  c,\n  b\nfrom t\nwhere a > 1");
ok(r.filter((x) => x.t === "add").length === 2 && r.filter((x) => x.t === "del").length === 0, "pure additions found");
const r2 = D.lineDiff("select 1\nfrom a", "select 1\nfrom b");
ok(r2.length === 2 && r2[1].t === "chg" && r2[1].l.s === "from a" && r2[1].r.s === "from b", "changed line paired old/new");
ok(D.lineDiff("a\n b", "a\nb").every((x) => x.t === "eq"), "whitespace-only changes ignored");
const f = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));
const mk = (sql) => P.analyze(f({ "dbt_project.yml": "name: t\n", "models/m.sql": sql }));
const d = D.compare(mk("select 1 as id from {{ ref('x') }}"), mk("select 1 as id, 2 as v from {{ ref('x') }}\nwhere 1=1"));
const ch = d.models.changed.find((m) => m.name === "m");
ok(ch && ch.sql && /where/.test(ch.sql.after) && !/where/.test(ch.sql.before), "changed model carries old and new SQL");
console.log(fail ? "FAILED" : "ALL PASSED"); process.exit(fail ? 1 : 0);
