// Tags and source freshness. Run: node tests/tags.js
["yaml", "sql", "lineage", "manifest", "project", "diff"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project, Df = globalThis.DbtDoc.diff;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const f = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));

const files = {
  "dbt_project.yml": "name: t\nmodels:\n  t:\n    +tags: [all_models]\n    marts:\n      +tags: ['finance']\n",
  "models/src.yml": `version: 2
sources:
  - name: raw
    tags: [pii]
    loaded_at_field: _loaded_at
    freshness:
      warn_after: {count: 12, period: hour}
      error_after: {count: 24, period: hour}
    tables:
      - name: orders
        tags: [core]
      - name: events
        freshness:
          warn_after: {count: 1, period: day}
      - name: static_ref
        freshness: null
      - name: custom_field
        loaded_at_field: updated_at
`,
  "models/stg.sql": "{{ config(tags=['daily', 'stg']) }}\nselect 1 as id from {{ source('raw','orders') }}",
  "models/schema.yml": "version: 2\nmodels:\n  - name: stg\n    tags: ['from_yaml']\n    config:\n      tags: ['from_config']\n",
  "models/marts/fct.sql": "select id from {{ ref('stg') }}",
};
const r = P.analyze(f(files));
const t = (n) => r.modelMap.get(n).tags.join();
ok(t("stg") === "all_models,daily,from_config,from_yaml,stg", "model tags: SQL config + YAML + project: " + t("stg"));
ok(t("fct") === "all_models,finance", "tags inherited from dbt_project.yml folders: " + t("fct"));
const s = (n) => r.sourceMap.get("source:raw." + n);
ok(s("orders").freshness.warnAfter === "12 hour" && s("orders").freshness.errorAfter === "24 hour" && s("orders").loadedAtField === "_loaded_at", "source-level freshness inherited by the table: " + JSON.stringify(s("orders").freshness));
ok(s("events").freshness.warnAfter === "1 day" && s("events").freshness.errorAfter === "24 hour", "table-level freshness overrides warn_after and inherits error_after from the source: " + JSON.stringify(s("events").freshness));
ok(s("static_ref").freshness === null, "freshness: null switches it off for a table");
ok(s("custom_field").loadedAtField === "updated_at", "table loaded_at_field overrides");
ok(eq(s("orders").tags.sort(), ["core", "pii"]) && r.stats.sourcesWithFreshness === 3, "source tags (source + table) and count: " + s("orders").tags + " / " + r.stats.sourcesWithFreshness);
ok(r.stats.tagsCount.daily === 1 && r.stats.tagsCount.all_models === 2, "tag counts: " + JSON.stringify(r.stats.tagsCount));

// results of `dbt source freshness`
const results = { results: [
  { unique_id: "source.t.raw.orders", status: "warn", max_loaded_at: "2026-12-01T08:00:00+00:00", snapshotted_at: "2026-12-01T21:00:00+00:00", max_loaded_at_time_ago_in_s: 46800.4, criteria: { warn_after: { count: 12, period: "hour" }, error_after: { count: 24, period: "hour" } } },
  { unique_id: "source.t.raw.events", status: "pass", max_loaded_at: "2026-12-01T20:00:00+00:00", max_loaded_at_time_ago_in_s: 3600, criteria: {} },
] };
const r2 = P.analyze(f(files).concat([{ path: "target/sources.json", text: JSON.stringify(results) }]));
const o = r2.sourceMap.get("source:raw.orders").freshnessResult;
ok(o.status === "warn" && o.ageSeconds === 46800 && r2.stats.freshnessByStatus.warn === 1 && r2.stats.freshnessByStatus.pass === 1, "sources.json results attached: " + JSON.stringify(r2.stats.freshnessByStatus));
ok(r2.precision.freshnessResults === 2, "number of results read");

// manifest: tags and freshness of sources and nodes
const manifest = { metadata: { project_name: "t" },
  sources: { "source.t.raw.orders": { resource_type: "source", source_name: "raw", name: "orders", package_name: "t", database: "DB", schema: "RAW", identifier: "orders", relation_name: "DB.RAW.orders", tags: ["pii", "from_manifest"], loaded_at_field: "ts", freshness: { warn_after: { count: 6, period: "hour" }, error_after: { count: 12, period: "hour" }, filter: null }, columns: {} } },
  nodes: { "model.t.m1": { resource_type: "model", name: "m1", package_name: "t", database: "DB", schema: "S", alias: "m1", relation_name: "DB.S.m1", original_file_path: "models/m1.sql", config: { materialized: "view" }, tags: ["nightly", "gold"], raw_code: "select id from {{ source('raw','orders') }}", compiled_code: "select id from DB.RAW.orders", depends_on: { nodes: ["source.t.raw.orders"] }, columns: {} } } };
const r3 = P.analyze([{ path: "target/manifest.json", text: JSON.stringify(manifest) }]);
ok(r3.modelMap.get("m1").tags.join() === "gold,nightly", "model tags from the manifest: " + r3.modelMap.get("m1").tags);
const ms = r3.sourceMap.get("source:raw.orders");
ok(ms.freshness.warnAfter === "6 hour" && ms.loadedAtField === "ts" && ms.tags.includes("from_manifest"), "source freshness and tags from the manifest: " + JSON.stringify(ms.freshness));

// dbt writes empty thresholds for a source without freshness: nothing must be shown for it
const emptyFresh = { warn_after: { count: null, period: null }, error_after: { count: null, period: null }, filter: null };
const mf2 = { metadata: { project_name: "t" }, nodes: {}, sources: {
  "source.t.raw.plain": { resource_type: "source", source_name: "raw", name: "plain", package_name: "t", database: "DB", schema: "RAW", identifier: "plain", relation_name: "DB.RAW.plain", tags: [], freshness: emptyFresh },
  "source.t.raw.timed": { resource_type: "source", source_name: "raw", name: "timed", package_name: "t", database: "DB", schema: "RAW", identifier: "timed", relation_name: "DB.RAW.timed", tags: [], freshness: { warn_after: { count: 6, period: "hour" }, error_after: { count: null, period: null }, filter: null } } } };
const r5 = P.analyze([{ path: "target/manifest.json", text: JSON.stringify(mf2) }]);
ok(r5.sourceMap.get("source:raw.plain").freshness === null, "empty thresholds in the manifest: no freshness");
ok(r5.sourceMap.get("source:raw.timed").freshness.warnAfter === "6 hour" && r5.stats.sourcesWithFreshness === 1, "a real threshold is kept, and only it is counted");

// comparison
const r4 = P.analyze(f(Object.assign({}, files, { "models/stg.sql": "{{ config(tags=['weekly']) }}\nselect 1 as id from {{ source('raw','orders') }}", "models/src.yml": files["models/src.yml"].replace("count: 12", "count: 6") })));
const d = Df.compare(r, r4);
ok(d.models.changed.find((m) => m.name === "stg").changes.some((c) => c.type === "tags"), "tag change detected in the comparison");
ok(d.sources.changed.some((x) => /freshness/.test(x.note)), "freshness threshold change detected: " + JSON.stringify(d.sources.changed.map((x) => x.note)));
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
