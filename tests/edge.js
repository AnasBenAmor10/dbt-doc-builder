// Edge cases for the SQL parser / lineage. Run: node tests/edge.js
["yaml", "sql", "lineage", "project"].forEach((m) => require(`../js/${m}.js`));
const P = globalThis.DbtDoc.project;
const files = (o) => Object.entries(o).map(([path, text]) => ({ path, text }));
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const r = P.analyze(files({
  "dbt_project.yml": "name: t\n",
  "models/_src.yml": `version: 2
sources:
  - name: s
    tables:
      - name: a
        columns: [{name: id}, {name: x}, {name: amount}, {name: dt}]
      - name: b
        columns: [{name: id}, {name: y}]
`,
  "models/m_ambig.sql": "select id, x, y from {{ source('s','a') }} a join {{ source('s','b') }} b on a.id = b.id",
  "models/m_subq.sql": "select t.id, t.total from (select id, sum(amount) as total from {{ source('s','a') }} group by id) t where t.total > (select avg(amount) from {{ source('s','a') }})",
  "models/m_corr.sql": "select a.id, (select max(b.y) from {{ source('s','b') }} b where b.id = a.id) as max_y from {{ source('s','a') }} a",
  "models/m_qualify.sql": "select id, x, dt from {{ source('s','a') }} qualify row_number() over (partition by id order by dt desc) = 1",
  "models/m_distinct.sql": "select distinct on (id) id, x from {{ source('s','a') }}",
  "models/m_union.sql": "select id, x as v from {{ source('s','a') }} union all select id, y as v from {{ source('s','b') }}",
  "models/m_rec.sql": "with recursive r(n) as (select 1 union all select n+1 from r where n < 3) select n from r",
  "models/m_incr.sql": "{{ config(materialized='incremental') }}\nselect id, x from {{ source('s','a') }}\n{% if is_incremental() %} where dt > (select max(dt) from {{ this }}) {% endif %}",
  "models/m_dateadd.sql": "select dateadd(day, 1, dt) as next_day, date_trunc('month', dt) as m, extract(year from dt) as y, datediff('day', dt, current_date) as age from {{ source('s','a') }}",
  "models/m_star_join.sql": "select a.*, b.y from {{ ref('m_ambig') }} a join {{ source('s','b') }} b on a.id = b.id",
  "models/m_using.sql": "select id, x, y from {{ source('s','a') }} join {{ source('s','b') }} using (id)",
  "models/m_cast.sql": "select cast(x as varchar(10)) as x_txt, id::number(38,0) as id_n, try_cast(amount as float) as amt, 'lit' as k, 1 as one from {{ source('s','a') }}",
  "models/m_cte_star.sql": "with a as (select * from {{ source('s','a') }}), b as (select id, y from {{ source('s','b') }}) select a.id, a.x, b.y from a left join b on a.id=b.id",
  "models/m_dynamic.sql": "{% set cols = ['p','q'] %}select id, {% for c in cols %} sum({{ c }}) as total_{{ c }}, {% endfor %} 1 as z from {{ source('s','a') }} group by id",
  "models/m_broken.sql": "select a, b from ( select c from",
  "models/m_ref_pkg.sql": "select * from {{ ref('other_pkg', 'ext_model') }}",
  "models/m_cross.sql": "select a.id, b.y from {{ source('s','a') }} a, {{ source('s','b') }} b where a.id = b.id",
  "models/m_badcte.sql": "with good as (select id, x from {{ source('s','a') }}),\n -- ==========\nbad as ( ), \nlast as (select id from {{ source('s','b') }}) select g.id, g.x, l.id as lid from good g join last l on g.id = l.id",
  "models/m_failed.sql": "select a, b from ( select c from",
  "models/_failed.yml": "version: 2\nmodels:\n  - name: m_failed\n    columns:\n      - name: a\n      - name: b\n",
  "models/m_uses_failed.sql": "select f.a, f.b as bb from {{ ref('m_failed') }} f",
  "models/m_trailing_union.sql": "with u as (\n select id, x from {{ source('s','a') }}\n union all\n -- select id, x from {{ source('s','b') }}\n) select id, x from u",
  "models/m_setblock.sql": "{% set flt %} where x in (select 1) {% endset %} select id, x from {{ source('s','a') }} {{ flt }}",
  "models/m_ifelse.sql": "select id from {{ source('s','a') }} {% if var('p') %} where id > 1 {% else %} where id > 2 {% endif %}",
  "models/m_hook.sql": "{{ config(materialized='table', post_hook=['{{ grant_select(this) }}']) }}\nwith source as (select id from {{ source('s','a') }}) select id from source",
  "models/m_lead.sql": "{{ some_macro() }} select id from {{ source('s','a') }}",
  "models/m_case.sql": "select id from {{ source('S','A') }}",
  "models/m_lone.sql": "select zz.id, zz.x from db.sch.tbl",
  "models/m_pivot.sql": "select * from {{ source('s','a') }} pivot(sum(amount) for x in ('a','b'))",
}));

const m = (n) => r.modelMap.get(n);
const deps = (n, c) => { const col = m(n).columns.find((x) => x.name === c); return col ? col.deps.map((d) => `${d.rel.replace(/^(model|source):/, "")}.${d.col}${d.ambiguous ? "?" : ""}`).sort() : null; };
ok(eq(deps("m_ambig", "id"), ["s.a.id?", "s.b.id?"]) || eq(deps("m_ambig", "id"), ["s.a.id", "s.b.id"]), "ambiguous id (declared in both) -> both flagged: " + deps("m_ambig", "id"));
ok(eq(deps("m_ambig", "y"), ["s.b.y"]) && eq(deps("m_ambig", "x"), ["s.a.x"]), "unique columns resolve to the right table");
ok(eq(deps("m_subq", "total"), ["s.a.amount"]), "derived table in FROM: " + deps("m_subq", "total"));
ok(eq(deps("m_corr", "max_y"), ["s.b.y"]), "correlated scalar subquery: " + deps("m_corr", "max_y"));
ok(eq(deps("m_qualify", "dt"), ["s.a.dt"]), "QUALIFY clause is skipped without error");
ok(m("m_distinct").columns.length === 2, "DISTINCT ON is handled: " + m("m_distinct").columns.map((c) => c.name));
ok(eq(deps("m_union", "v"), ["s.a.x", "s.b.y"]), "UNION ALL merges deps by position");
ok(m("m_rec").columns.length === 1, "recursive CTE parses");
ok(eq(deps("m_incr", "x"), ["s.a.x"]) && m("m_incr").materialization === "incremental", "incremental model with is_incremental block");
ok(eq(deps("m_dateadd", "next_day"), ["s.a.dt"]) && eq(deps("m_dateadd", "age"), ["s.a.dt"]), "date part keywords are not treated as columns: " + deps("m_dateadd", "age") + " " + deps("m_dateadd", "y"));
ok(eq(deps("m_star_join", "x"), ["m_ambig.x"]) && m("m_star_join").columns.some((c) => c.name === "y"), "a.* with join: " + deps("m_star_join", "x"));
ok(m("m_using").columns.length === 3, "JOIN USING parses");
ok(eq(deps("m_cast", "x_txt"), ["s.a.x"]) && eq(deps("m_cast", "id_n"), ["s.a.id"]) && eq(deps("m_cast", "amt"), ["s.a.amount"]), "casts keep the column dep (type is not a column)");
ok(m("m_cast").columns.find((c) => c.name === "k").kind === "constant", "literal is constant");
ok(eq(deps("m_cte_star", "x"), ["s.a.x"]) && eq(deps("m_cte_star", "y"), ["s.b.y"]), "CTE with select * then join");
ok(eq(m("m_dynamic").columns.map((c) => c.name), ["id", "total_p", "total_q", "z"]) && !m("m_dynamic").columns.some((c) => c.dynamic), "for-loop over a {% set %} list is expanded: " + m("m_dynamic").columns.map((c) => c.name));
ok(eq(deps("m_dynamic", "total_p"), ["s.a.p"]) && eq(deps("m_dynamic", "total_q"), ["s.a.q"]) && m("m_dynamic").columns.find((c) => c.name === "total_p").kind === "aggregation", "expanded loop columns keep their own source column");
ok(m("m_broken").warnings.length > 0, "broken SQL gives a warning, no crash: " + m("m_broken").warnings[0]);
ok(m("m_ref_pkg").warnings.some((w) => /not in this project/.test(w)), "ref to unknown model warns");
ok(eq(deps("m_cross", "y"), ["s.b.y"]), "comma join");
ok(m("m_pivot").warnings.some((w) => /PIVOT/.test(w)), "PIVOT warns");
ok(eq(deps("m_badcte", "x"), ["s.a.x"]) && m("m_badcte").warnings.some((w) => /CTE "bad"/.test(w)), "a CTE that cannot be read does not break the whole model: " + m("m_badcte").warnings.join(" | "));
ok(m("m_badcte").columns.length === 3, "other columns of that model are kept");
ok(eq(deps("m_uses_failed", "a"), ["m_failed.a"]) && !m("m_uses_failed").warnings.some((w) => /could not be matched/.test(w)), "model downstream of an unreadable model is not flooded with unresolved warnings: " + m("m_uses_failed").warnings);
ok(!m("m_failed").warnings.some((w) => /declared in YAML but not produced/.test(w)), "no 'declared in YAML but not produced' flood for an unreadable model");
ok(eq(deps("m_trailing_union", "x"), ["s.a.x"]) && !m("m_trailing_union").error && m("m_trailing_union").warnings.length === 0, "trailing UNION ALL with a commented-out query is ignored: " + m("m_trailing_union").warnings);
ok(eq(deps("m_setblock", "x"), ["s.a.x"]) && !m("m_setblock").error, "{% set %} block body is not part of the query: " + m("m_setblock").warnings);
ok(eq(deps("m_ifelse", "id"), ["s.a.id"]) && !m("m_ifelse").error, "if/else branches are not glued together: " + m("m_ifelse").warnings);
ok(eq(deps("m_hook", "id"), ["s.a.id"]) && !m("m_hook").error && m("m_hook").materialization === "table", "nested {{ }} inside a config hook: " + m("m_hook").warnings);
ok(eq(deps("m_lead", "id"), ["s.a.id"]) && !m("m_lead").error, "macro call before the SELECT: " + m("m_lead").warnings);
ok(eq(deps("m_case", "id"), ["s.a.id"]) && !r.warnings.some((w) => /not declared/.test(w)), "source name matched case-insensitively: " + r.warnings);
ok(!m("m_lone").warnings.some((w) => /could not be matched/.test(w)), "unknown qualifier with a single input is attributed to it: " + m("m_lone").warnings);
const inc = P.analyze(files({
  "dbt_project.yml": "name: t\nmodels:\n  t:\n    +materialized: incremental\n    marts:\n      +incremental_strategy: delete+insert\n",
  "models/m1.sql": "{{ config(materialized='incremental', incremental_strategy='merge', unique_key=['id','dt'], on_schema_change='sync_all_columns') }}\nselect 1 as id, 2 as dt",
  "models/m2.sql": "{{ config(materialized='incremental') }}\nselect 1 as id",
  "models/marts/m3.sql": "select 1 as id",
  "models/m4.sql": "{{ config(materialized='table') }}\nselect 1 as id",
}));
const im = (n) => inc.modelMap.get(n).incremental;
ok(im("m1").strategy === "merge" && im("m1").uniqueKey === "id, dt" && im("m1").onSchemaChange === "sync_all_columns", "incremental strategy, unique key list and on_schema_change from config(): " + JSON.stringify(im("m1")));
ok(im("m2").isDefault && im("m2").strategy === "", "no strategy set -> flagged as default");
ok(im("m3") && im("m3").strategy === "delete+insert", "strategy inherited from dbt_project.yml folder config: " + JSON.stringify(im("m3")));
ok(inc.modelMap.get("m4").incremental === null && inc.stats.byIncrementalStrategy["merge"] === 1, "only incremental models carry it; stats by strategy: " + JSON.stringify(inc.stats.byIncrementalStrategy));
const ty = P.analyze(files({
  "dbt_project.yml": "name: t\n",
  "models/s.yml": "version: 2\nsources:\n  - name: s\n    tables:\n      - name: a\n        columns:\n          - {name: id, data_type: number}\n          - {name: amount, data_type: float}\n          - {name: label}\n",
  "models/stg.sql": "select id, id as key_id, amount * 2 as dbl, sum(amount) as tot, label, id::varchar as id_txt from {{ source('s','a') }} group by all",
  "models/fct.sql": "select id, key_id, dbl, label, id_txt from {{ ref('stg') }}",
}));
const tp = (m, c) => ty.modelMap.get(m).columns.find((x) => x.name === c).dataType;
ok(tp("stg", "id") === "number" && tp("stg", "key_id") === "number", "direct select / rename from a source inherits its declared type");
ok(tp("fct", "id") === "number" && tp("fct", "key_id") === "number", "type travels through several models");
ok(tp("stg", "dbl") === "" && tp("stg", "tot") === "" && tp("fct", "dbl") === "", "computed columns without cast stay empty");
ok(tp("stg", "label") === "" && tp("fct", "label") === "", "no declared type upstream -> stays empty");
ok(/varchar/i.test(tp("stg", "id_txt")) && /varchar/i.test(tp("fct", "id_txt")), "cast type is kept and inherited: " + tp("fct", "id_txt"));
const al = P.analyze(files({
  "dbt_project.yml": "name: t\n",
  "models/s.yml": "version: 2\nsources:\n  - name: s\n    tables:\n      - name: orders\n        identifier: ORDERS_RAW_V2\n        columns: [{name: id}]\n",
  "models/stg_orders.sql": "{{ config(alias='orders_clean') }}\nselect id from {{ source('s','orders') }}",
  "models/fct.sql": "select id from {{ ref('stg_orders') }}",
}));
const am = (n) => al.modelMap.get(n);
ok(am("stg_orders").tableName === "orders_clean" && am("stg_orders").aliased && am("fct").tableName === "fct" && !am("fct").aliased, "alias from config(): table name differs from model name");
const lr = P.lineageRows(al, true)[0];
ok(lr.path === "s.orders.id -> stg_orders.id -> fct.id" && lr.tablePath === "s.ORDERS_RAW_V2.id -> orders_clean.id -> fct.id", "lineage path by model and by table name: " + lr.tablePath);
// ---- regressions found while testing real projects (jaffle_shop, edge project)
const rg = P.analyze(files({
  "dbt_project.yml": "name: t\nmodels:\n  t:\n    legacy:\n      +enabled: false\n",
  "models/docs.md": "{% docs order_status %}\nStatus of the order: placed, shipped or returned.\n{% enddocs %}\n",
  "models/_src.yml": "version: 2\nsources:\n  - name: s\n    tables:\n      - name: pay\n        columns: [{name: order_id}, {name: payment_method}, {name: amount}, {name: day}, {name: created_at}]\n",
  "models/_models.yml": "version: 2\nmodels:\n  - name: orders\n    description: '{{ doc(\"order_status\") }}'\n    columns:\n      - name: status\n        description: '{{ doc(\"order_status\") }}'\n      - name: other\n        description: '{{ doc(\"missing_block\") }}'\n      - name: credit_card_amount\n  - name: off_in_yml\n    config:\n      enabled: false\n  - name: looped\n    columns:\n      - name: id\n      - name: x_amount\n  - name: quoted\n    columns:\n      - name: Order ID\n        quote: true\n",
  "models/orders.sql": "{% set payment_methods = ['credit_card', 'coupon'] %}\nwith p as (select order_id, {% for m in payment_methods -%}\n sum(case when payment_method = '{{ m }}' then amount else 0 end) as {{ m }}_amount{% if not loop.last %},{% endif %}\n{% endfor %}, sum(amount) as total from {{ source('s','pay') }} group by order_id)\nselect order_id, 'x' as status, 1 as other, credit_card_amount, coupon_amount, total as amount from p",
  "models/looped.sql": "select order_id as id, {% for c in get_columns() %} sum({{ c }}) as {{ c }}_amount, {% endfor %} 1 as z from {{ source('s','pay') }} group by 1",
  "models/off_in_sql.sql": "{{ config(enabled=false) }}\nselect 1 as a",
  "models/off_in_yml.sql": "select 1 as a",
  "models/legacy/old.sql": "select 1 as a",
  "models/dates.sql": "select dateadd(day, 1, created_at) as next_day, date_trunc(day, created_at) as d, datediff(day, created_at, current_date) as age from {{ source('s','pay') }}",
  "models/quoted.sql": "select order_id as \"Order ID\", amount as \"Montant €\", amount as \"AMT\" from {{ source('s','pay') }}",
  "models/spine.sql": "with days as ({{ dbt.date_spine('day', \"cast('2020-01-01' as date)\", \"cast('2030-01-01' as date)\") }}) select * from days",
}));
const g = (n) => rg.modelMap.get(n);
const gc = (n, c) => g(n) && g(n).columns.find((x) => x.name === c);
const gdeps = (n, c) => { const col = gc(n, c); return col ? col.deps.map((d) => `${d.rel.replace(/^(model|source):/, "")}.${d.col}`).sort() : null; };
ok(eq(gdeps("orders", "credit_card_amount"), ["s.pay.amount", "s.pay.payment_method"]) && gc("orders", "coupon_amount") && gc("orders", "credit_card_amount").kind === "aggregation", "for-loop with loop.last builds one column per payment method");
ok(!g("orders").warnings.some((w) => /not produced/.test(w)) && !g("orders").columns.some((c) => /^_expr_/.test(c.name)), "no false 'declared in YAML but not produced' warning after loop expansion: " + g("orders").warnings);
ok(gc("orders", "amount").kind === "aggregation", "sum() read through a CTE is an aggregation, not a rename: " + gc("orders", "amount").kind);
ok(g("looped").warnings.some((w) => /get_columns\(\)/.test(w) && /manifest/.test(w)) && !g("looped").warnings.some((w) => /x_amount/.test(w)), "a loop over a macro is reported once instead of 'column not produced': " + g("looped").warnings);
ok(!g("off_in_sql") && !g("off_in_yml") && !g("old") && rg.warnings.some((w) => /enabled=false/.test(w) && /off_in_sql/.test(w) && /off_in_yml/.test(w) && /old/.test(w)), "models with enabled=false (SQL config, YAML, dbt_project.yml) are left out: " + rg.warnings.filter((w) => /enabled/.test(w)));
ok(/placed, shipped or returned/.test(gc("orders", "status").description) && /placed, shipped/.test(g("orders").description), "{{ doc() }} descriptions are read from the .md docs blocks: " + gc("orders", "status").description);
ok(rg.warnings.some((w) => /missing_block/.test(w)), "unknown doc() block is reported");
ok(eq(gdeps("dates", "next_day"), ["s.pay.created_at"]) && eq(gdeps("dates", "d"), ["s.pay.created_at"]) && eq(gdeps("dates", "age"), ["s.pay.created_at"]), "date part (day) is not read as a column even when the source has a 'day' column: " + gdeps("dates", "next_day"));
ok(gc("quoted", "Order ID") && gc("quoted", "Montant €") && gc("quoted", "amt") && !g("quoted").warnings.some((w) => /not produced/.test(w)), "quoted identifiers keep their spelling: " + g("quoted").columns.map((c) => c.name));
ok(g("spine").warnings.some((w) => /dbt\.date_spine/.test(w)) && !JSON.stringify(g("spine").warnings).includes("__JX"), "a CTE written by a macro names the macro, not an internal placeholder: " + g("spine").warnings);
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
