// Regression tests for the second review of the tool (broken columns, count(*), compare, seeds behind sources, stats, search).
// Run: node tests/review.js
["yaml", "sql", "lineage", "manifest", "project", "diff", "search", "exporters"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project, DF = globalThis.DbtDoc.diff, S = globalThis.DbtDoc.search, X = globalThis.DbtDoc.exporters;
const files = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };

const base = {
  "dbt_project.yml": "name: shop\n",
  "seeds/raw_customers.csv": "id,email,name\n1,a@b.c,A\n",
  "seeds/raw_orders.csv": "id,customer_id,amount\n1,1,10\n",
  "models/_src.yml": `version: 2
sources:
  - name: raw
    tables:
      - name: customers
        identifier: raw_customers
        columns: [{name: id}, {name: email}, {name: name}]
      - name: orders
        identifier: raw_orders
        columns: [{name: id}, {name: customer_id}, {name: amount}]
`,
  "models/staging/stg_customers.sql": "select id as customer_id, email from {{ source('raw', 'customers') }}",
  "models/staging/stg_orders.sql": "select id as order_id, customer_id, amount from {{ source('raw', 'orders') }}",
  "models/staging/stg_star.sql": "select * from {{ source('raw', 'events') }}",
  "models/marts/dim_customers.sql": "select c.customer_id, c.email, count(*) as order_count, sum(o.amount) as total from {{ ref('stg_customers') }} c left join {{ ref('stg_orders') }} o on c.customer_id = o.customer_id group by 1, 2",
  "models/_models.yml": "version: 2\nmodels:\n  - name: dim_customers\n    description: One row per customer.\n    columns:\n      - name: customer_id\n      - name: ghost\n        description: declared but never built\n",
  "models/_exposures.yml": "version: 2\nexposures:\n  - name: dash\n    type: dashboard\n    owner: {name: me}\n    depends_on:\n      - ref('stg_orders')\n",
};
const v1 = P.analyze(files(base));
const v2 = P.analyze(files(Object.assign({}, base, {
  "models/staging/stg_customers.sql": "select id as customer_id from {{ source('raw', 'customers') }}",
  "models/_models.yml": base["models/_models.yml"].replace("One row per customer.", "One row per customer (version 2)."),
})));
const col = (r, m, c) => r.modelMap.get(m).columns.find((x) => x.name === c);

// 1. a column whose parent column was removed is shown as broken, with what is missing
const em = col(v2, "dim_customers", "email");
ok(em && em.kind === "broken" && em.missing && em.missing.some((x) => x.ref === "c.email" && x.inputs.includes("model:stg_customers")), "removed parent column: dim_customers.email is broken, not direct: " + JSON.stringify(em && { kind: em.kind, missing: em.missing }));
ok(col(v1, "dim_customers", "email").kind !== "broken", "the same column is not broken while its parent exists");

// 2. count(*) depends on the rows of the tables it reads
const oc = col(v1, "dim_customers", "order_count");
ok(oc.deps.length > 0 && oc.deps.every((d) => d.rows && d.col === "*"), "count(*) has row dependencies: " + JSON.stringify(oc.deps));
const impOrders = P.impact(v1, "source:raw.orders");
const dimImp = impOrders.models.find((m) => m.name === "dim_customers");
ok(dimImp && dimImp.columns.some((c) => c.col === "order_count"), "impact of raw.orders reaches dim_customers.order_count: " + JSON.stringify(dimImp && dimImp.columns));
ok(!P.impact(v1, "model:stg_orders", "order_id").models.some((m) => m.columns.some((c) => c.col === "order_count")), "the impact of one column does not include count(*)");
const leaves = v1.trace("dim_customers", "order_count").leaves.map((l) => l.rel || l.id);
ok(leaves.length > 0, "the trace of count(*) reaches the tables it counts: " + JSON.stringify(leaves));

// 3. compare: description changes, broken lineage, version names
v1.loadedFrom = "shop_v1.zip"; v2.loadedFrom = "shop_v2.zip";
const d = DF.compare(v1, v2);
const md = DF.toMarkdown(d);
ok(d.summary.descriptionsChanged >= 1 && /version 2/.test(md), "a model description change is listed: " + d.summary.descriptionsChanged);
ok(d.summary.lineageBroken >= 1 && /broken lineage/.test(md) && !/email: \[[^\]]*\] → -/.test(md), "a column that loses its parent shows 'broken lineage', not '-'");
ok(/shop \(shop_v1\.zip\) → shop \(shop_v2\.zip\)/.test(md), "two versions with the same name are told apart by their folder or zip: " + md.split("\n")[0]);

// 4. select * with unknown columns: no column, and the model says so through hasStar
ok(v1.modelMap.get("stg_star").columns.length === 0 && v1.modelMap.get("stg_star").hasStar, "select * from an undeclared source has no known column and is flagged as select *");

// 5. a seed that loads the table of a source feeds the models that read the source
const seed = v1.modelMap.get("raw_customers");
ok(seed.feedsSources.includes("source:raw.customers") && seed.downstream.includes("stg_customers"), "seed raw_customers is linked to source raw.customers: " + JSON.stringify({ feeds: seed.feedsSources, down: seed.downstream }));
ok(v1.sourceMap.get("source:raw.customers").seed === "raw_customers", "the source knows the seed that loads it");
const seedImp = P.impact(v1, "model:raw_customers");
ok(seedImp.models.some((m) => m.name === "dim_customers") && seedImp.models.every((m) => !m.name.startsWith(":")), "impact of the seed reaches dim_customers through the source: " + seedImp.models.map((m) => m.name));
ok(seedImp.models.find((m) => m.name === "stg_customers").columns.some((c) => c.col === "email"), "seed columns are followed into the source's columns");
ok(P.upstream(v1, "model:stg_customers").items.some((x) => x.type === "seed" && x.name === "raw_customers"), "the seed shows upstream of the model that reads its source");

// 6. a YAML column that the SQL does not produce is not counted as a column
ok(v1.stats.columnsNotProduced === 1 && !v1.modelMap.get("dim_customers").columns.filter((c) => c.notProduced).some((c) => c.name !== "ghost"), "ghost is counted apart: " + v1.stats.columnsNotProduced);
const real = v1.models.filter((m) => m.kind !== "seed").reduce((a, m) => a + m.columns.length, 0);
ok(v1.stats.columns === real - 1, "stats.columns leaves out the column that is not produced: " + v1.stats.columns + " vs " + real);
// a project that reads seeds only: the export says so instead of an empty sources table
const onlySeeds = P.analyze(files({
  "dbt_project.yml": "name: jaffle\n",
  "seeds/raw_customers.csv": "id,first_name\n1,A\n",
  "models/stg_customers.sql": "select id as customer_id, first_name from {{ ref('raw_customers') }}",
}));
const mdSeeds = X.toMarkdown(onlySeeds);
ok(/the models read seeds/.test(mdSeeds) && /read 1 seed\(s\) instead: raw_customers/.test(mdSeeds) && !/\| Source table \| Used by \|/.test(mdSeeds), "Markdown export of a seeds-only project explains that the models read seeds");

// 7. search: seeds in their own group, location without repeating the layer
const idx = S.build(v1);
const res = S.run(idx, "raw_customers");
ok(res.groups.some((g) => g.type === "seed" && g.label === "Seeds" && g.items.some((i) => i.name === "raw_customers")) && !res.groups.some((g) => g.type === "model" && g.items.some((i) => i.name === "raw_customers")), "a seed is found under Seeds, not Models");
const stg = idx.entries.find((e) => e.name === "stg_orders" && e.type === "model");
ok(stg.where === "staging", "location is 'staging', not 'staging · staging': " + stg.where);

// 9. an exposure on a model that is not final is still counted by impact
const imp9 = P.impact(v1, "source:raw.orders");
ok(imp9.exposures.some((e) => e.name === "dash") && !imp9.finals.includes("stg_orders"), "exposure on a non-final model is in the impact counter (the page explains where it is attached)");

console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
