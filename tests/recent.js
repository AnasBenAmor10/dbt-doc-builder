// Recent projects: the saved copy must reopen exactly like the shared HTML page does, and the module must stay silent without IndexedDB.
// (the browser storage itself is exercised in the browser.) Run: node tests/recent.js
["i18n", "yaml", "sql", "lineage", "manifest", "project", "diff", "exporters", "recent"].forEach((m) => require(`../js/${m}.js`));
const { project: P, recent: R, exporters: X } = globalThis.DbtDoc;
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
(async () => {
  const f = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));
  const r = P.analyze(f({ "dbt_project.yml": "name: demo\nmodel-paths: [models]\n", "models/s.yml": "version: 2\nsources:\n  - name: raw\n    tables:\n      - name: a\n",
    "models/stg_a.sql": "select id, upper(name) as name from {{ source('raw','a') }}", "models/fct.sql": "select id, name from {{ ref('stg_a') }}" }));
  const back = P.rehydrate(JSON.parse(JSON.stringify(P.serialize(r, { includeSql: true }))));
  ok(back.models.length === r.models.length && back.project.name === "demo", "a saved copy comes back with the same models");
  ok(back.modelMap.get("stg_a").sql.includes("upper(name)"), "the SQL is kept");
  ok(JSON.stringify(P.lineageRows(back, true).map((x) => [x.model, x.column, x.sourceTable, x.sourceColumn])) === JSON.stringify(P.lineageRows(r, true).map((x) => [x.model, x.column, x.sourceTable, x.sourceColumn])), "column lineage is identical after the round trip");
  ok(JSON.stringify(P.impact(back, "source:raw.a", "name").models.map((m) => m.name)) === JSON.stringify(P.impact(r, "source:raw.a", "name").models.map((m) => m.name)), "impact analysis is identical after the round trip");
  let md = ""; try { md = X.toMarkdown(back); } catch (e) { md = "ERR " + e.message; }
  ok(md === X.toMarkdown(r), "the Markdown export of a reopened copy equals the original");
  ok(R.available() === false, "no IndexedDB in node: the module reports it");
  ok((await R.list()).length === 0 && (await R.save(r, P.serialize, "x")) === false, "without IndexedDB: list is empty, save does nothing");
  ok(R.enabled() === false, "remembering is off until the person turns it on (the copy holds the SQL code)");
  ok(R.keyOf("jaffle_shop", "a.zip") !== R.keyOf("jaffle_shop", "b.zip") && R.keyOf("x", "") === "x", "two projects with the same name opened from different places get different entries");
  console.log(fail ? "FAILED" : "ALL PASSED"); process.exit(fail ? 1 : 0);
})();
