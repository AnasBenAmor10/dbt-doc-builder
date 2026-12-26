// Test generator: proposals, the YAML it writes and how it adds lines to existing files. Run: node tests/testgen.js
const fs = require("fs"), path = require("path");
["i18n", "yaml", "sql", "lineage", "manifest", "project", "testgen"].forEach((m) => require(`../js/${m}.js`));
const { project: P, testgen: TG, yaml: Y, i18n: I } = globalThis.DbtDoc;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const f = (o) => Object.entries(o).map(([p, text]) => ({ path: p, text }));
const find = (s, model, col, test) => s.proposals.find((p) => p.model === model && (p.column || null) === (col || null) && p.test === test);

// ---- sample project
function readAll(dir, base) { const out = []; (function w(d) { fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const full = path.join(d, e.name); if (e.isDirectory()) w(full); else out.push({ path: path.relative(base, full).replace(/\\/g, "/"), text: fs.readFileSync(full, "utf8") }); }); })(dir); return out; }
const root = path.join(__dirname, "..", "sample_project");
const R = P.analyze(readAll(root, path.dirname(root)));
const S = TG.suggest(R);
ok(S.proposals.length > 0, `proposals on the sample project: ${S.proposals.length}`);
ok(S.skipped.map((x) => x.model).sort().join() === "int_customer_orders,int_order_totals", "ephemeral models are left out: " + S.skipped.map((x) => x.model));
ok(!S.proposals.some((p) => p.model.startsWith("int_")), "no test proposed on an ephemeral model");
ok(find(S, "fct_orders", "order_key", "unique") && find(S, "fct_orders", "order_key", "not_null"), "surrogate key gets unique + not_null");
ok(!find(S, "fct_orders", "order_id", "unique") && !find(S, "stg_orders", "order_id", "not_null"), "existing tests are not proposed again");
const srcFind = (s2, table, col, test) => s2.proposals.find((p) => p.isSource && p.model === table && p.column === col && p.test === test);
ok(srcFind(S, "raw.products", "product_id", "unique") && srcFind(S, "raw.products", "product_id", "unique").confidence === "medium" && !find(S, "stg_products", "product_id", "unique"), "the key of stg_products (a plain select * of raw.products) is tested once, on the source table, marked probable");
const rel = find(S, "stg_payments", "order_id", "relationships");
ok(rel && rel.args.to === "ref('stg_orders')" && rel.args.field === "order_id", "foreign key to the key of another model");
ok(!find(S, "stg_orders", "customer_id", "relationships"), "an existing relationships test is kept as it is");
ok(!S.proposals.some((p) => p.test === "accepted_values"), "no accepted_values on a CASE or UNION output: the SQL already guarantees them");
ok(!S.proposals.some((p) => /accepted_range/.test(p.test)), "no range on a COUNT: it can never be negative anyway");
ok(find(S, "rpt_revenue_monthly", null, "dbt_utils.unique_combination_of_columns") && find(S, "rpt_revenue_monthly", null, "dbt_utils.unique_combination_of_columns").args.combination_of_columns.join() === "revenue_month,country_name,customer_segment", "GROUP BY on several columns gives unique_combination_of_columns");
ok(!S.proposals.some((p) => p.group !== "tests"), "no type check without catalog.json or declared types");
ok(S.hasUtils, "dbt_utils is seen as available (the project calls dbt_utils.)");

const B = TG.build(R, S.proposals.filter((p) => p.selected));
const nf = B.files.find((x) => x.isNew), marts = B.files.find((x) => x.path === "models/marts/_marts.yml"), stg = B.files.find((x) => x.path === "models/staging/_staging.yml");
ok(nf && marts && stg && !B.snippets.length, "one new file + the two existing YAML files, nothing to paste by hand: " + B.files.map((x) => x.path));
ok(B.key === "tests", "the project writes tests: so the generated YAML does too");
const nfy = Y.parse(nf.text);
ok(nfy && nfy.version === 2 && nfy.models.every((m) => !R.modelMap.get(m.name).ymlFile), "the new file only holds models without a YAML entry");
const orig = fs.readFileSync(path.join(root, "models/marts/_marts.yml"), "utf8");
ok(marts.text.startsWith(orig.replace(/\s+$/, "").split("\n").slice(0, 9).join("\n")), "the existing lines stay at their place");
ok(orig.split("\n").filter(Boolean).every((l) => marts.text.split("\n").includes(l)), "every line of the existing file is still there");
const my = Y.parse(marts.text), fo = my.models.find((m) => m.name === "fct_orders");
ok(JSON.stringify(fo.columns.find((c) => c.name === "order_id").tests) === JSON.stringify(["unique", "not_null"]) && fo.columns.find((c) => c.name === "order_key").tests.join() === "unique,not_null", "old tests kept, new column added with its tests");
ok(Y.parse(stg.text).models.find((m) => m.name === "stg_payments").columns.find((c) => c.name === "order_id").tests[0].relationships.to === "ref('stg_orders')", "a column is added to a model that already lists other columns");

// ---- merge into flow lists, data_tests key, new columns: key
const files2 = {
  "dbt_project.yml": "name: p\nrequire-dbt-version: '>=1.8.0'\n",
  "packages.yml": "packages:\n  - package: dbt-labs/dbt_utils\n    version: 1.3.0\n",
  "models/schema.yml": "version: 2\n\nmodels:\n  # the orders\n  - name: stg_orders\n    description: Orders\n    columns:\n      - name: order_id\n        data_tests: [unique]   # only one\n      - name: status\n  - name: \"stg_customers\"\n    description: no columns listed\n",
  "models/stg_orders.sql": "select id as order_id, customer_id, case when s = 1 then 'open' when s = 2 then 'closed' end as status, count(*) over () as n from {{ source('s','o') }}",
  "models/stg_customers.sql": "select id as customer_id, name from {{ source('s','c') }}",
  "models/fct_x.sql": "{{ config(materialized='incremental', unique_key='x_id') }} select x_id, coalesce(amount, 0) as amount, row_number() over (order by x_id) as rn from {{ ref('stg_orders') }}",
};
const R2 = P.analyze(f(files2)), S2 = TG.suggest(R2);
ok(find(S2, "stg_orders", "order_id", "not_null") && !find(S2, "stg_orders", "order_id", "unique"), "a key tested unique gets the missing not_null only");
ok(find(S2, "stg_orders", "status", "accepted_values") === undefined, "the CASE output itself gets no accepted_values");
ok(find(S2, "stg_orders", "customer_id", "relationships") && find(S2, "stg_orders", "customer_id", "relationships").args.to === "ref('stg_customers')", "foreign key found by name");
ok(find(S2, "fct_x", "x_id", "unique") && /unique_key/.test(find(S2, "fct_x", "x_id", "unique").reason), "incremental unique_key is a key");
ok(!find(S2, "fct_x", "amount", "not_null") && !find(S2, "fct_x", "rn", "dbt_utils.accepted_range"), "nothing on COALESCE(x, 0) or row_number(): the SQL guarantees them");
const B2 = TG.build(R2, S2.proposals);
ok(B2.key === "data_tests", "the project uses data_tests: the generated YAML does too");
const sch = B2.files.find((x) => x.path === "models/schema.yml");
ok(sch && !B2.snippets.length, "schema.yml rewritten without falling back to hand pasting");
const sy = Y.parse(sch.text);
ok(sy.models.find((m) => m.name === "stg_orders").columns.find((c) => c.name === "order_id").data_tests.join() === "unique,not_null", "flow list [unique] becomes a list with the old test first");
ok(sch.text.includes("# the orders") && /data_tests:  # only one/.test(sch.text) && sch.lines.some((l) => l.del && /# only one/.test(l.s)), "comments kept, also the one after the rewritten flow line, which is shown as replaced");
ok(sy.models.find((m) => m.name === "stg_customers").columns.find((c) => c.name === "customer_id").data_tests.join() === "unique,not_null", "a model with no columns: gets a columns: block");
ok(B2.files.find((x) => x.isNew) && Y.parse(B2.files.find((x) => x.isNew).text).models.map((m) => m.name).join() === "fct_x", "a model without YAML goes in the new file");

// ---- values a CASE expects, relationships already covered upstream
const files6 = {
  "dbt_project.yml": "name: p\n",
  "models/stg_orders.sql": "select id as order_id, customer_id, status from {{ source('s','o') }}",
  "models/stg_customers.sql": "select id as customer_id from {{ source('s','c') }}",
  "models/fct_orders.sql": "select o.order_id, o.customer_id, case when o.status = 'placed' then 'open' when o.status in ('shipped', 'done') then 'closed' end as state, case o.status when 'placed' then 1 else 0 end as is_new from {{ ref('stg_orders') }} o",
};
const S6 = TG.suggest(P.analyze(f(files6)));
const av = find(S6, "stg_orders", "status", "accepted_values");
ok(av && av.args.values.join() === "placed,shipped,done" && av.confidence === "medium" && !av.selected, "a CASE downstream lists the values of the input column (with an ELSE: proposed but not chosen): " + (av && av.args.values));
ok(!find(S6, "fct_orders", "state", "accepted_values"), "the CASE output is not tested");
ok(find(S6, "stg_orders", "customer_id", "relationships") && !find(S6, "fct_orders", "customer_id", "relationships"), "a plain copy of a column already checked against the same model gets no second relationships test");
const S7 = TG.suggest(P.analyze(f(Object.assign({}, files6, { "models/fct_orders.sql": "select o.order_id, case when o.status = 'placed' then 'open' when o.status = 'shipped' then 'closed' end as state from {{ ref('stg_orders') }} o" }))));
ok(find(S7, "stg_orders", "status", "accepted_values") && find(S7, "stg_orders", "status", "accepted_values").selected, "a CASE without ELSE: the values are chosen");

// ---- column types: contract or one test per column (needs types from catalog.json or the YAML)
const files8 = {
  "dbt_project.yml": "name: p\n",
  "packages.yml": "packages:\n  - package: metaplane/dbt_expectations\n    version: 0.10.8\n",
  "models/schema.yml": "version: 2\nmodels:\n  - name: fct_a\n    config:\n      materialized: table\n    columns:\n      - name: a_id\n        data_type: integer\n        tests: [unique]\n      - name: label\n        data_type: varchar\n  - name: fct_b\n    columns:\n      - name: b_id\n        data_type: integer\n      - name: gone\n        data_type: varchar\n",
  "models/fct_a.sql": "select id as a_id, label from {{ source('s','a') }}",
  "models/fct_b.sql": "select id as b_id from {{ source('s','b') }}",
};
const R8 = P.analyze(f(files8)), S8 = TG.suggest(R8);
const ct = S8.proposals.find((p) => p.model === "fct_a" && p.test === "contract");
ok(ct && ct.group === "contract" && ct.args.columns.map((c) => c.name + ":" + c.type).join() === "a_id:integer,label:varchar", "contract proposed on a final model whose column types are all known");
ok(!S8.proposals.some((p) => p.model === "fct_b" && p.test === "contract") && S8.typesUnknown.some((x) => x.model === "fct_b" && x.notProduced), "no contract when the YAML lists a column the SQL does not produce");
const tt = S8.proposals.filter((p) => p.group === "typetests" && p.model === "fct_a");
ok(tt.length === 2 && tt.every((p) => p.selected && p.test === "dbt_expectations.expect_column_values_to_be_of_type"), "one type test per column, chosen because dbt_expectations is installed");
const B8 = TG.build(R8, S8.proposals.filter((p) => p.group !== "typetests" && p.model === "fct_a"));
const y8 = Y.parse(B8.files.find((x) => x.path === "models/schema.yml").text).models.find((m) => m.name === "fct_a");
ok(y8.config.materialized === "table" && y8.config.contract.enforced === true && y8.columns.find((c) => c.name === "a_id").tests.join() === "unique,not_null", "contract added inside the existing config:, old settings and tests kept");
ok(!B8.snippets.length, "the contract is written in the file, not given to paste");
const R9 = P.analyze(f({ "dbt_project.yml": "name: p\n", "models/fct_c.sql": "select 1 as c_id", "models/s.yml": "version: 2\nmodels:\n  - name: fct_c\n    columns:\n      - name: c_id\n        data_type: int\n" }));
const S9 = TG.suggest(R9);
ok(S9.proposals.filter((p) => p.group === "typetests").every((p) => !p.selected), "without dbt_expectations, the type tests are shown but not chosen");

// ---- dbt 1.10+ puts the arguments of a test under arguments:
ok(!B2.nested && /\n {14}to: ref\('stg_customers'\)/.test(B2.files.find((x) => x.path === "models/schema.yml").text), "dbt 1.8: arguments stay at the top level of the test");
const R5 = P.analyze(f(Object.assign({}, files2, { "dbt_project.yml": "name: p\nrequire-dbt-version: ['>=1.10.0', '<3.0.0']\n" }))), B5 = TG.build(R5, TG.suggest(R5).proposals);
const y5 = Y.parse(B5.files.find((x) => x.path === "models/schema.yml").text).models.find((m) => m.name === "stg_orders").columns.find((c) => c.name === "customer_id");
ok(B5.nested && y5.data_tests[0].relationships.arguments.to === "ref('stg_customers')", "dbt 1.10+: arguments are nested under arguments:");

// ---- layout it does not rewrite -> paste by hand; project opened from a saved copy -> paste by hand
const files3 = Object.assign({}, files2, { "models/schema.yml": "version: 2\nmodels: [{name: stg_orders, columns: [{name: order_id}]}]\n" });
const R3 = P.analyze(f(files3)), B3 = TG.build(R3, TG.suggest(R3).proposals);
ok(B3.snippets.some((x) => x.model === "stg_orders" && x.why === "layout") && !B3.files.some((x) => x.path === "models/schema.yml"), "flow-style models: list is left alone, the lines are given to paste");
const R4 = P.rehydrate(JSON.parse(JSON.stringify(P.serialize(R2)))), B4 = TG.build(R4, TG.suggest(R4).proposals);
ok(B4.snippets.length && B4.snippets.every((x) => x.why === "notext"), "reopened copy (no YAML text): declared models are given to paste");

// ---- nothing to propose
const full = {
  "dbt_project.yml": "name: p\n",
  "models/s.yml": "version: 2\nmodels:\n  - name: stg_a\n    columns:\n      - name: a_id\n        tests: [unique, not_null]\n      - name: label\n",
  "models/stg_a.sql": "select id as a_id, label from {{ source('s','a') }}",
};
ok(TG.suggest(P.analyze(f(full))).proposals.length === 0, "a project already tested everywhere gets no proposal");

// ---- keys named the warehouse way (ID_SITE, CD_SITE, NUM_INTERVENTION), uppercase SQL, no test anywhere
const wh = {
  "dbt_project.yml": "name: wh\n",
  "models/src.yml": "version: 2\nsources:\n  - name: RAW\n    tables: [{name: SITE}, {name: EQUIPEMENT}, {name: INTERVENTION}, {name: MESURE}]\n",
  "models/staging/stg_raw_site.sql": "SELECT CD_SITE, LB_SITE FROM {{ source('RAW', 'SITE') }}",
  "models/staging/stg_raw_equipement.sql": "SELECT ID_EQUIPEMENT, CD_SITE, LB_EQUIPEMENT FROM {{ source('RAW', 'EQUIPEMENT') }}",
  "models/staging/stg_raw_intervention.sql": "SELECT NUM_INTERVENTION, ID_EQUIPEMENT, CD_STATUT FROM {{ source('RAW', 'INTERVENTION') }}",
  "models/staging/stg_raw_mesure.sql": "SELECT ID_EQUIPEMENT, DT_MESURE, VAL_MESURE FROM {{ source('RAW', 'MESURE') }}",
  "models/marts/equipements.sql": "SELECT E.ID_EQUIPEMENT, E.LB_EQUIPEMENT, S.LB_SITE, E.CD_SITE FROM {{ ref('stg_raw_equipement') }} E LEFT JOIN {{ ref('stg_raw_site') }} S ON S.CD_SITE = E.CD_SITE",
  "models/marts/interventions_equipement.sql": "SELECT I.NUM_INTERVENTION, I.ID_EQUIPEMENT, Q.LB_EQUIPEMENT FROM {{ ref('stg_raw_intervention') }} I JOIN {{ ref('equipements') }} Q ON I.ID_EQUIPEMENT = Q.ID_EQUIPEMENT",
  "models/marts/equipements_par_site.sql": "SELECT S.CD_SITE, E.ID_EQUIPEMENT FROM {{ ref('stg_raw_site') }} S LEFT JOIN {{ ref('stg_raw_equipement') }} E ON E.CD_SITE = S.CD_SITE",
};
const RW = P.analyze(f(wh)), SW = TG.suggest(RW);
const sf = (t, c, x) => srcFind(SW, t, c, x);
ok(sf("RAW.SITE", "cd_site", "unique") && sf("RAW.EQUIPEMENT", "id_equipement", "unique") && sf("RAW.INTERVENTION", "num_intervention", "unique") && sf("RAW.SITE", "cd_site", "not_null"), "keys named CD_SITE, ID_EQUIPEMENT, NUM_INTERVENTION are recognised on the source tables");
ok(sf("RAW.EQUIPEMENT", "cd_site", "relationships") && sf("RAW.EQUIPEMENT", "cd_site", "relationships").args.to === "source('RAW', 'SITE')" && sf("RAW.MESURE", "id_equipement", "relationships").args.to === "source('RAW', 'EQUIPEMENT')", "foreign keys between source tables point to source()");
ok(!find(SW, "stg_raw_site", "cd_site", "unique") && !find(SW, "stg_raw_equipement", "cd_site", "relationships") && !SW.keyless.includes("stg_raw_site"), "a staging model that copies its source keeps its key without testing it again, and its foreign key is not checked twice");
ok(!find(SW, "equipements", "id_equipement", "unique") && !SW.keyless.includes("equipements"), "a LEFT JOIN on the key of the joined table keeps the key of the first table (already tested there)");
ok(!SW.keyless.includes("interventions_equipement"), "an inner join on the key of the joined table keeps it too, whichever side the key is written on");
ok(find(SW, "equipements_par_site", "cd_site", "unique") && find(SW, "equipements_par_site", "cd_site", "unique").confidence === "medium" && find(SW, "equipements_par_site", "cd_site", "unique").reason.includes("named after"), "a join that may repeat rows does not carry a key: only the name hints at one, marked probable");
ok(SW.keyless.includes("stg_raw_mesure") && SW.sourcesKeyless.includes("RAW.MESURE") && !find(SW, "stg_raw_mesure", "id_equipement", "unique"), "a table whose key cannot be found is listed, nothing is guessed");
const SWk = TG.suggest(RW, { keys: new Map([["stg_raw_mesure", "dt_mesure"], ["source:RAW.MESURE", "dt_mesure"]]) });
ok(find(SWk, "stg_raw_mesure", "dt_mesure", "unique") && !SWk.keyless.includes("stg_raw_mesure") && srcFind(SWk, "RAW.MESURE", "dt_mesure", "unique"), "a key chosen by the person gets its tests, on a model or a source table");
ok(SW.proposals.every((p) => p.id === [p.isSource ? "source:" + p.model : p.model, p.column || "", p.test].join("|")) && new Set(SW.proposals.map((p) => p.id)).size === SW.proposals.length, "proposal ids stay the same when the key choices change");
const BW = TG.build(RW, SW.proposals.filter((p) => p.selected)), srcFile = BW.files.find((x) => x.path === "models/src.yml");
ok(!srcFile && BW.snippets.some((x) => x.isSource && x.why === "layout"), "a sources file written in flow style ([{name: SITE}]) is left alone: its lines are given to paste");
const wh2 = Object.assign({}, wh, { "models/src.yml": "version: 2\nsources:\n  - name: RAW\n    tables:\n      - name: SITE\n        description: les sites\n      - name: EQUIPEMENT\n        columns:\n          - name: ID_EQUIPEMENT\n            description: id\n      - name: INTERVENTION\n      - name: MESURE\n" });
const RW2 = P.analyze(f(wh2)), BW2 = TG.build(RW2, TG.suggest(RW2).proposals.filter((p) => p.selected)), syf = BW2.files.find((x) => x.path === "models/src.yml");
const syy = syf && Y.parse(syf.text), tb = (n) => syy.sources[0].tables.find((x) => x.name === n);
ok(syf && !syf.isNew && tb("SITE").description === "les sites" && tb("SITE").data_tests === undefined && JSON.stringify(tb("SITE").columns.find((c) => c.name === "cd_site").data_tests) === JSON.stringify(["unique", "not_null"]), "source tests are added under the table in its own sources file, the lines already there stay");
ok(tb("EQUIPEMENT").columns.length === 2 && tb("EQUIPEMENT").columns.find((c) => c.name === "ID_EQUIPEMENT").description === "id" && tb("EQUIPEMENT").columns.find((c) => c.name === "cd_site").data_tests[0].relationships.to === "source('RAW', 'SITE')", "a declared column gets its tests in place, the foreign key points to source()");
ok(!BW2.snippets.length && !BW2.files.some((x) => x.isNew && /sources:/.test(x.text)), "nothing to paste by hand, and no second declaration of a source in a new file");
const keyless = { "dbt_project.yml": "name: k\n", "models/stg_a.sql": "SELECT X, Y FROM {{ source('s','a') }}" };
const SK = TG.suggest(P.analyze(f(keyless)));
ok(!SK.proposals.length && SK.keyless.join() === "stg_a", "no key found: nothing proposed, and the model is listed as keyless so the page does not say it is tested");

// ---- keys made of several columns, and keys corrected by the person
const ck = {
  "dbt_project.yml": "name: ck\n",
  "models/src.yml": "version: 2\nsources:\n  - name: RAW\n    tables:\n      - name: SITE\n      - name: STOCK\n      - name: MESURE\n",
  "models/stg_raw_site.sql": "SELECT CD_SITE, LB_SITE FROM {{ source('RAW', 'SITE') }}",
  "models/stg_raw_stock.sql": "SELECT CD_SITE, CD_ARTICLE, QTE FROM {{ source('RAW', 'STOCK') }}",
  "models/stg_raw_mesure.sql": "SELECT ID_CAPTEUR, DT_MESURE, VALEUR FROM {{ source('RAW', 'MESURE') }}",
  "models/mvt_stock.sql": "SELECT M.CD_SITE, M.CD_ARTICLE, M.QTE, S.QTE AS QTE_STOCK FROM {{ ref('stg_raw_stock') }} M LEFT JOIN {{ ref('stg_raw_stock') }} S ON S.CD_SITE = M.CD_SITE AND S.CD_ARTICLE = M.CD_ARTICLE",
};
const RC = P.analyze(f(ck)), SC = TG.suggest(RC);
const combo = (s2, isSrc, name) => s2.proposals.find((p) => !!p.isSource === isSrc && p.model === name && p.test === "dbt_utils.unique_combination_of_columns");
ok(combo(SC, false, "stg_raw_stock") && combo(SC, false, "stg_raw_stock").args.combination_of_columns.join() === "cd_site,cd_article" && combo(SC, false, "stg_raw_stock").confidence === "medium", "a table joined on two columns together gets unique_combination_of_columns on them, marked probable");
ok(SC.keysInfo.find((x) => x.id === "stg_raw_stock").why === "join" && !SC.keyless.includes("stg_raw_stock"), "that composite key is shown as found, from the join");
const SC2 = TG.suggest(RC, { keys: new Map([["source:RAW.MESURE", ["id_capteur", "dt_mesure"]]]) });
const cm = combo(SC2, true, "RAW.MESURE");
ok(cm && cm.args.combination_of_columns.join() === "id_capteur,dt_mesure" && cm.confidence === "high" && SC2.proposals.filter((p) => p.isSource && p.model === "RAW.MESURE" && p.test === "not_null").map((p) => p.column).join() === "id_capteur,dt_mesure", "a key chosen on two columns gives unique_combination_of_columns and not_null on each column");
ok(!SC2.sourcesKeyless.includes("RAW.MESURE") && SC2.keysInfo.find((x) => x.id === "source:RAW.MESURE").chosen, "a chosen composite key is no longer listed as missing");
ok(!SC2.keyless.includes("stg_raw_mesure") && SC2.keysInfo.find((x) => x.id === "stg_raw_mesure").why === "inherited" && !combo(SC2, false, "stg_raw_mesure"), "a model that copies every column of that composite key keeps it, without testing it again");
const SC3 = TG.suggest(RC, { keys: new Map([["source:RAW.SITE", ["lb_site"]]]) });
ok(srcFind(SC3, "RAW.SITE", "lb_site", "unique") && !srcFind(SC3, "RAW.SITE", "cd_site", "unique"), "a detected key can be replaced by another column");
const SC4 = TG.suggest(RC, { keys: new Map([["source:RAW.SITE", []]]) });
ok(!SC4.proposals.some((p) => p.isSource && p.model === "RAW.SITE") && !SC4.sourcesKeyless.includes("RAW.SITE") && !SC4.proposals.some((p) => p.test === "relationships" && /SITE/.test(p.args.to)), "no key: nothing proposed on that table, it is not listed as missing, and nothing points to it");
const BC = TG.build(RC, SC2.proposals.filter((p) => p.isSource && p.model === "RAW.MESURE").map((p) => Object.assign({}, p)));
const bcy = Y.parse(BC.files.find((x) => x.path === "models/src.yml").text).sources[0].tables.find((x) => x.name === "MESURE");
ok(bcy.data_tests && Object.keys(bcy.data_tests[0])[0] === "dbt_utils.unique_combination_of_columns" && bcy.columns.length === 2, "the composite key of a source goes at table level, the not_null under each column");

// ---- the person does not want to test the source tables: the keys come back on the models
const SNS = TG.suggest(RW, { sources: false });
ok(!SNS.proposals.some((p) => p.isSource) && find(SNS, "stg_raw_site", "cd_site", "unique") && find(SNS, "stg_raw_equipement", "id_equipement", "unique") && find(SNS, "stg_raw_equipement", "cd_site", "relationships"), "without the sources, the keys and foreign keys are tested on the staging models that read them");
ok(!SNS.keysInfo.some((x) => x.isSource), "without the sources, no source table is listed for its key");

// ---- translations of the reasons
I.setLang("fr");
const missingFr = S.proposals.concat(S2.proposals, SW.proposals, SWk.proposals, SC.proposals, SC2.proposals, SC3.proposals).map((p) => p.reason).filter((r) => !I.FR[r]);
ok(!missingFr.length, "every reason has a French translation" + (missingFr.length ? ": " + missingFr.join(" | ") : ""));
const Bfr = TG.build(R, S.proposals.filter((p) => p.selected));
ok(/# .*clé/.test(Bfr.files.find((x) => x.isNew).text), "the comments of the YAML follow the language");
I.setLang("en");

console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
