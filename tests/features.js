// Impact analysis and version comparison. Run: node tests/features.js
["yaml", "sql", "lineage", "manifest", "project", "diff"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project, Df = globalThis.DbtDoc.diff;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const f = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));
const base = {
  "dbt_project.yml": "name: p\n",
  "models/src.yml": "version: 2\nsources:\n  - name: s\n    tables:\n      - name: a\n        columns: [{name: id}, {name: amount}, {name: note}]\n      - name: b\n        columns: [{name: id}, {name: label}]\n",
  "models/stg_a.sql": "select id, amount, note from {{ source('s','a') }}",
  "models/stg_b.sql": "select id, label from {{ source('s','b') }}",
  "models/fct.sql": "select a.id, a.amount * 2 as double_amount, b.label from {{ ref('stg_a') }} a join {{ ref('stg_b') }} b on a.id = b.id",
  "models/rpt.sql": "select label, sum(double_amount) as total from {{ ref('fct') }} group by label",
  "models/other.sql": "select id from {{ ref('stg_b') }}",
};
const A = P.analyze(f(base));

// ---- impact
let i = P.impact(A, "source:s.a", "amount");
ok(i.models.map((m) => m.name).join() === "stg_a,fct,rpt", "column impact follows the chain: " + i.models.map((m) => m.name));
ok(i.finals.includes("rpt") && !i.finals.includes("other"), "final models affected: " + i.finals);
ok(i.models.find((m) => m.name === "fct").columns.map((c) => c.col).join() === "double_amount", "affected columns of fct");
ok(i.also.length === 0, "no model flagged only by edge");
i = P.impact(A, "source:s.a", "note");
ok(i.models.length === 1 && i.models[0].name === "stg_a" && i.also.map((m) => m.name).join() === "fct,rpt", "unused column: only stg_a by lineage, others 'also reads the table': " + i.also.map((m) => m.name));
i = P.impact(A, "source:s.b");
ok(i.models.map((m) => m.name).sort().join() === "fct,other,rpt,stg_b", "whole table impact: " + i.models.map((m) => m.name));
i = P.impact(A, "model:stg_a", "id");
ok(i.models.some((m) => m.name === "fct"), "model column impact");

const AE = P.analyze(f(Object.assign({}, base, { "models/exp.yml": "version: 2\nexposures:\n  - name: revenue_dashboard\n    type: dashboard\n    owner: {name: Bob}\n    depends_on:\n      - ref('rpt')\n" })));
i = P.impact(AE, "source:s.a", "amount");
const rptI = i.models.find((m) => m.name === "rpt");
ok(rptI.path.join(">") === "stg_a>fct>rpt", "path from the change to the final model: " + rptI.path);
ok(rptI.exposures.join() === "revenue_dashboard" && i.exposures.length === 1, "exposure downstream of a final model");

const up = P.upstream(A, "model:rpt", "total");
ok(up.items.map((x) => x.name).join() === "fct,stg_a,s.a", "upstream of a final model column: " + up.items.map((x) => x.name));
ok(up.items.find((x) => x.name === "fct").columns.join() === "double_amount" && up.items.find((x) => x.name === "s.a").columns.join() === "amount", "upstream columns involved: " + JSON.stringify(up.items.map((x) => [x.name, x.columns])));
ok(up.items.find((x) => x.name === "s.a").path.join(">") === "s.a>stg_a>fct>rpt", "path to the model: " + up.items.find((x) => x.name === "s.a").path);
ok(P.impact(AE, "model:rpt").exposures.length === 1 && P.impact(AE, "model:rpt").models.length === 0, "a final model with an exposure: no model downstream, exposure shown");

// ---- compare
const same = Df.compare(A, P.analyze(f(base)));
ok(same.summary.same && same.summary.breaking === 0, "identical versions -> no change");
const v2 = Object.assign({}, base, {
  "models/stg_a.sql": "select id, amount from {{ source('s','a') }}",             // note removed (unused downstream)
  "models/fct.sql": "select a.id, a.amount * 3 as double_amount, b.label, 1 as flag from {{ ref('stg_a') }} a join {{ ref('stg_b') }} b on a.id = b.id", // expression + new column
  "models/new_model.sql": "select id from {{ ref('stg_b') }}",
});
delete v2["models/other.sql"];
const D = Df.compare(A, P.analyze(f(v2)));
ok(D.models.added.map((m) => m.name).join() === "new_model", "added model");
ok(D.models.removed.map((m) => m.name).join() === "other", "removed model");
const fc = D.models.changed.find((m) => m.name === "fct");
ok(fc && fc.columns.added.join() === "flag" && fc.columns.expression.map((c) => c.col).join() === "double_amount", "added column and changed expression in fct");
const sa = D.models.changed.find((m) => m.name === "stg_a");
ok(sa && sa.columns.removed.join() === "note", "column removed in stg_a");
ok(!D.breaking.some((b) => b.column === "note"), "removing an unused column is not flagged breaking");
ok(D.impacted.includes("rpt"), "downstream models to re-check: " + D.impacted);
const v3 = Object.assign({}, base, { "models/stg_a.sql": "select id, note from {{ source('s','a') }}" }); // amount removed, used by fct
const D3 = Df.compare(A, P.analyze(f(v3)));
ok(D3.breaking.some((b) => b.kind === "column removed" && b.column === "amount" && b.usedBy.includes("fct")), "removed column used downstream is breaking: " + JSON.stringify(D3.breaking));
// comparison against a saved snapshot (serialize -> JSON -> rehydrate)
const snap = P.rehydrate(JSON.parse(JSON.stringify(P.serialize(A))));
const D4 = Df.compare(snap, P.analyze(f(v2)));
ok(D4.summary.modelsAdded === 1 && D4.summary.modelsRemoved === 1, "comparison with a saved snapshot works");
ok(Df.toMarkdown(D).includes("## Models changed") && Df.csvRows(D).length > 0, "markdown and csv exports");
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
