// Run: node tests/run.js   (analyzes sample_project and checks the lineage)
const fs = require("fs"), path = require("path");
["yaml", "sql", "lineage", "project"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project;

function readAll(dir, base) {
  const out = [];
  (function walk(d) {
    fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push({ path: path.relative(base, full).replace(/\\/g, "/"), text: fs.readFileSync(full, "utf8") });
    });
  })(dir);
  return out;
}
const root = path.join(__dirname, "..", "sample_project");
const result = P.analyze(readAll(root, path.dirname(root)));

let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL:", msg); } else console.log("ok  :", msg); };
const model = (n) => result.modelMap.get(n);
const col = (m, c) => model(m).columns.find((x) => x.name === c);
const deps = (m, c) => (col(m, c) ? col(m, c).deps.map((d) => `${d.rel.replace(/^(model|source):/, "")}.${d.col}`).sort() : null);
const leaves = (m, c) => result.trace(m, c).leaves.map((l) => `${l.label}.${l.col}`).sort();
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("project:", result.project.name, "| root:", JSON.stringify(result.project.root));
ok(result.stats.models === 12, `12 models (got ${result.stats.models})`);
ok(result.stats.seeds === 1 && result.stats.snapshots === 1, "1 seed, 1 snapshot");
ok(result.stats.sourceTables === 7 && result.stats.sourceTablesUnused === 1, `7 source tables, 1 unused (${result.stats.sourceTables}/${result.stats.sourceTablesUnused})`);
ok(eq(deps("stg_customers", "customer_id"), ["raw.customers.id"]), "stg_customers.customer_id <- raw.customers.id (through CTEs)");
ok(eq(deps("stg_customers", "full_name"), ["raw.customers.first_name", "raw.customers.last_name"]), "full_name concat");
ok(col("stg_customers", "country_code").kind === "expression", "country_code keeps its original kind through SELECT * over a CTE");
ok(eq(deps("stg_orders", "ordered_at"), ["raw.orders.created_at"]) && col("stg_orders", "ordered_at").dataType.toLowerCase() === "timestamp", "cast ::timestamp keeps type");
ok(eq(deps("stg_orders", "order_date"), ["raw.orders.created_at"]), "cast(created_at as date)");
ok(eq(deps("stg_payments", "amount"), ["raw.payments.amount_cents"]), "amount_cents / 100.0");
ok(col("stg_products", "anything") === undefined && model("stg_products").hasStar, "stg_products is SELECT * on a source without columns");
ok(eq(deps("stg_web_events", "customer_id"), ["raw.web_events.payload"]), "json path payload:customer_id::number");
ok(eq(deps("stg_web_events", "sku"), ["raw.web_events.payload"]), "flatten value comes from payload");
ok(eq(deps("int_order_totals", "items_amount"), ["stg_order_items.quantity", "stg_products.unit_price"]), "sum of quantity*unit_price via CTEs and join");
ok(col("int_order_totals", "items_amount").kind === "aggregation", "aggregation kind");
ok(eq(deps("int_customer_orders", "order_rank"), ["stg_orders.customer_id", "stg_orders.ordered_at"]) && col("int_customer_orders", "order_rank").kind === "window", "window function");
ok(eq(deps("dim_customers", "email"), ["stg_customers.email"]), "dim_customers.email from c.* star expansion");
ok(col("dim_customers", "customer_id") && col("dim_customers", "country_code"), "star expanded with known upstream columns");
ok(eq(deps("dim_customers", "country_name"), ["country_codes.country_name"]), "country_name from seed");
ok(eq(deps("dim_customers", "lifetime_orders"), ["int_customer_orders.*"]) && col("dim_customers", "lifetime_orders").deps.every((d) => d.rows), "count(*) reads no column but depends on the rows of int_customer_orders: " + deps("dim_customers", "lifetime_orders"));
ok(eq(deps("dim_customers", "last_order_date"), ["int_customer_orders.order_date"]), "max(order_date)");
ok(col("dim_customers", "customer_segment").kind === "expression", "case on a count(*) column is an expression, not a constant");
ok(deps("fct_orders", "total_paid") !== null && !JSON.stringify(model("fct_orders")).includes("__JX"), "jinja for-loop is expanded and no placeholder leaks");
ok(col("fct_orders", "total_paid").kind === "aggregation", "sum() read through a CTE keeps the aggregation kind");
ok(eq(deps("fct_orders", "total_paid"), ["stg_payments.amount"]), "fct_orders.total_paid");
ok(eq(deps("fct_orders", "balance_due"), ["int_order_totals.items_amount", "stg_payments.amount"]), "balance_due combines two models");
ok(eq(deps("fct_orders", "order_key"), ["stg_orders.customer_id", "stg_orders.order_id"]), "surrogate key macro resolves its column names");
ok(eq(leaves("fct_orders", "balance_due"), ["raw.order_items.quantity", "raw.payments.amount_cents", "raw.products.unit_price"]), "balance_due traces to 3 raw source columns: " + leaves("fct_orders", "balance_due"));
ok(eq(leaves("rpt_revenue_monthly", "revenue"), ["raw.payments.amount_cents"]), "rpt_revenue_monthly.revenue <- raw.payments.amount_cents");
ok(eq(leaves("rpt_revenue_monthly", "country_name"), ["country_codes.country_name"]), "country_name <- seed");
ok(eq(leaves("rpt_customer_activity", "activity_date"), ["raw.orders.created_at", "raw.web_events.loaded_at"]) , "union: both branches contribute: " + leaves("rpt_customer_activity", "activity_date"));
ok(eq(deps("customers_snapshot", "email"), ["stg_customers.email"]), "snapshot lineage");
ok(model("rpt_revenue_monthly").isFinal && model("rpt_customer_activity").isFinal && !model("fct_orders").isFinal, "final models detected");
ok(model("stg_orders").materialization === "view" && model("dim_customers").materialization === "table" && model("int_order_totals").materialization === "ephemeral", "materialization from config / dbt_project.yml");
ok(result.relationships.some((r) => r.model === "fct_orders" && r.kind === "join" && r.left.join() === "stg_orders.order_id"), "join relationship fct_orders orders.order_id = totals.order_id");
ok(result.relationships.some((r) => r.kind === "test" && r.model === "stg_orders"), "relationships test captured");
ok(result.sourceMap.get("source:raw.products").usedColumns.includes("unit_price"), "columns used on source raw.products inferred through SELECT *: " + result.sourceMap.get("source:raw.products").usedColumns);
ok(result.sourceMap.get("source:raw.legacy_returns").usedBy.length === 0, "unused source detected");

console.log("\nSTATS", JSON.stringify(result.stats, null, 1).slice(0, 1200));
console.log("\nwarnings:", result.warnings);
result.models.forEach((m) => { if (m.warnings.length) console.log("model warn", m.name, m.warnings); });
const rows = P.lineageRows(result, true);
console.log("lineage rows (final models):", rows.length, "\n", rows.slice(0, 3));
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
