// manifest.json / catalog.json support. Run: node tests/manifest.js
["yaml", "sql", "lineage", "manifest", "project"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const deps = (r, n, c) => { const col = r.modelMap.get(n).columns.find((x) => x.name === c); return col ? col.deps.map((d) => d.rel.replace(/^(model|source):/, "") + "." + d.col).sort() : null; };

const manifest = {
  metadata: { project_name: "demo", dbt_version: "1.8.0" },
  sources: { "source.demo.raw.orders": { resource_type: "source", source_name: "raw", name: "orders", package_name: "demo", database: "DB", schema: "RAW", identifier: "ORDERS", relation_name: '"DB"."RAW"."ORDERS"', columns: {} } },
  nodes: {
    "model.demo.stg_orders": { resource_type: "model", name: "stg_orders", package_name: "demo", database: "DB", schema: "STG", alias: "stg_orders", relation_name: '"DB"."STG"."STG_ORDERS"', original_file_path: "models/stg_orders.sql", config: { materialized: "table" },
      raw_code: "select * from {{ source('raw','orders') }}", compiled_code: 'select * from "DB"."RAW"."ORDERS"', depends_on: { nodes: ["source.demo.raw.orders"] }, description: "from manifest", columns: {} },
    "model.demo.m_macro": { resource_type: "model", name: "m_macro", package_name: "demo", database: "DB", schema: "MART", alias: "m_macro", relation_name: "DB.MART.M_MACRO", original_file_path: "models/m_macro.sql", config: { materialized: "incremental" },
      raw_code: "select {{ my_unknown_macro() }} from {{ ref('stg_orders') }}", compiled_code: "select order_id, amount * 2 as double_amount from DB.STG.STG_ORDERS s", depends_on: { nodes: ["model.demo.stg_orders"] }, columns: {} },
    "model.demo.int_eph": { resource_type: "model", name: "int_eph", package_name: "demo", database: "DB", schema: "X", alias: "int_eph", relation_name: null, original_file_path: "models/int_eph.sql", config: { materialized: "ephemeral" },
      raw_code: "select order_id from {{ ref('stg_orders') }}", compiled_code: "select order_id from DB.STG.STG_ORDERS", depends_on: { nodes: ["model.demo.stg_orders"] }, columns: {} },
    "model.demo.uses_eph": { resource_type: "model", name: "uses_eph", package_name: "demo", database: "DB", schema: "MART", alias: "uses_eph", relation_name: "DB.MART.USES_EPH", original_file_path: "models/uses_eph.sql", config: { materialized: "view" },
      raw_code: "select order_id from {{ ref('int_eph') }}", compiled_code: "with __dbt__cte__int_eph as (select order_id from DB.STG.STG_ORDERS) select order_id from __dbt__cte__int_eph", depends_on: { nodes: ["model.demo.int_eph"] }, columns: {} },
    "test.demo.not_null_stg_orders_order_id": { resource_type: "test", name: "not_null_stg_orders_order_id", attached_node: "model.demo.stg_orders", column_name: "order_id", test_metadata: { name: "not_null", kwargs: {} } },
  },
};
const catalog = {
  sources: { "source.demo.raw.orders": { columns: { ORDER_ID: { type: "NUMBER", index: 1, name: "ORDER_ID" }, AMOUNT: { type: "FLOAT", index: 2, name: "AMOUNT" } } } },
  nodes: { "model.demo.stg_orders": { columns: { ORDER_ID: { type: "NUMBER", index: 1, name: "ORDER_ID" }, AMOUNT: { type: "FLOAT", index: 2, name: "AMOUNT" } } } },
};
const J = (o) => JSON.stringify(o);
const sqlFiles = [
  { path: "dbt_project.yml", text: "name: demo\n" },
  { path: "models/stg_orders.sql", text: manifest.nodes["model.demo.stg_orders"].raw_code },
  { path: "models/m_macro.sql", text: manifest.nodes["model.demo.m_macro"].raw_code },
  { path: "models/int_eph.sql", text: manifest.nodes["model.demo.int_eph"].raw_code },
  { path: "models/uses_eph.sql", text: manifest.nodes["model.demo.uses_eph"].raw_code },
];

const without = P.analyze(sqlFiles);
ok(without.modelMap.get("m_macro").columns.some((c) => c.kind === "macro"), "without manifest the unknown macro stays opaque");

const r = P.analyze(sqlFiles.concat([{ path: "target/manifest.json", text: J(manifest) }, { path: "target/catalog.json", text: J(catalog) }]));
ok(r.precision.manifest && r.precision.catalog, "manifest and catalog detected");
ok(eq(deps(r, "m_macro", "double_amount"), ["stg_orders.amount"]), "macro resolved through compiled SQL: " + deps(r, "m_macro", "double_amount"));
ok(eq(deps(r, "m_macro", "order_id"), ["stg_orders.order_id"]), "compiled SQL columns found");
ok(r.modelMap.get("m_macro").materialization === "incremental" && r.modelMap.get("stg_orders").materialization === "table", "materialization taken from the manifest");
ok(eq(deps(r, "stg_orders", "order_id"), ["raw.orders.order_id"]), "SELECT * over a source resolved with catalog columns: " + deps(r, "stg_orders", "order_id"));
ok(r.modelMap.get("stg_orders").columns.find((c) => c.name === "amount").dataType === "float", "column type from catalog");
ok(r.modelMap.get("stg_orders").description === "from manifest" && r.modelMap.get("stg_orders").columns.find((c) => c.name === "order_id").tests.length === 1, "description and tests from the manifest when no YAML");
ok(eq(r.modelMap.get("uses_eph").upstream, ["int_eph"]), "ephemeral dependency keeps its own node (raw SQL used): " + r.modelMap.get("uses_eph").upstream);
ok(r.precision.compiledModels === 3 && r.precision.rawModels === 1, "compiled/raw counts: " + J(r.precision));
ok(r.project.dbtVersion === "1.8.0", "dbt version shown");

const only = P.analyze([{ path: "target/manifest.json", text: J(manifest) }, { path: "target/catalog.json", text: J(catalog) }]);
ok(only.models.length === 4 && eq(deps(only, "m_macro", "double_amount"), ["stg_orders.amount"]), "manifest-only mode rebuilds the project: " + only.models.map((m) => m.name));

const other = P.analyze([{ path: "dbt_project.yml", text: "name: another\n" }, { path: "models/a.sql", text: "select 1 as x" }, { path: "target/manifest.json", text: J(manifest) }]);
ok(!other.precision.manifest && other.warnings.some((w) => /another project|belongs to/.test(w)), "manifest of another project is ignored");
const bad = P.analyze(sqlFiles.concat([{ path: "target/manifest.json", text: "{not json" }]));
ok(bad.warnings.some((w) => /manifest.json could not be read/.test(w)) && bad.models.length === 4, "broken manifest falls back to the SQL files");
// a model switched off with enabled=false is not counted as read from its raw SQL (it is not built at all)
const off = P.analyze(sqlFiles.concat([{ path: "models/old.sql", text: "{{ config(enabled=false) }}\nselect 1 as x" }, { path: "target/manifest.json", text: J(manifest) }]));
ok(off.precision.compiledModels + off.precision.rawModels === off.models.filter((m) => m.kind !== "seed").length && !off.modelMap.has("old"), "compiled + raw counts only the models that are built: " + J({ c: off.precision.compiledModels, r: off.precision.rawModels }));
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
