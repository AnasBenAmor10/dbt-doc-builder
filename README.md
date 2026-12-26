# dbt Documentation Builder

Give it a dbt project folder, get the documentation:

- **Sources used** by the project and, for each, the models and columns that read it
- **Statistics**: number of models (by layer and materialization), seeds, snapshots, tests, documentation coverage, longest chain, most impactful models
- **How models are linked**: `ref()` / `source()` dependencies (graph) and the **join conditions** found in the SQL, plus YAML `relationships` tests
- **Columns per model**: type, expression, transformation kind (direct, rename, expression, aggregation, window, macro...), description, tests
- **Search**: one field at the top (shortcut `/` or Ctrl+K) searches models, source tables, columns, tags, descriptions and the SQL code, with a preview and an *Open* button. *Exact* (the default) looks for the text you typed; *Tolerant* also accepts missing letters. It also works in the shared HTML file.
- **Column lineage**: from raw source columns, through every intermediate model, up to the final models (graph, paths, CSV)
- **Impact analysis**: what is upstream and downstream of a source, a model or a column, by level
- **Compare two versions** of a project (what changed, what may break)
- **Test generator**: finds the models and columns without tests and proposes the useful dbt tests for them, each with its reason, with the kinds of tests to tick (keys, foreign keys, accepted values, dbt contract, type tests), as YAML to download
- **Exports**: coloured Excel workbook, Markdown, standalone HTML report, interactive HTML to share, JSON

Everything runs **in your browser**. No install, no upload, no AI service: files never leave your PC, which makes it safe for client projects.

## Demo
A 6-minute video (English, with voice-over and subtitles) on the sample project: loading a project, overview, sources, models and their SQL, model and column lineage, search, impact analysis, the test generator, comparing two versions, exports, the shared interactive HTML, the `target/` artifacts, recent projects, English / French and dark mode.

https://github.com/user-attachments/assets/962b1d14-e11f-4f0b-995c-b2512aed5176

[subtitles (SRT)](docs/demo/dbt-doc-builder-demo.srt)

## Tour of the tool
The screenshots below use the sample project in `sample_project/` (a fictional shop).

### 1. Start screen
Choose **Document a project** (one folder, everything below) or **Compare two versions**. Clicking the logo comes back here.

![Start screen](docs/screenshots/01-start-screen.png)

### 2. Overview
Counts (models, seeds, snapshots, sources, columns, tests), models by layer and materialization, documentation coverage, the most impactful models and the models with the most inputs. Tags and source freshness appear here when the project defines them. *Things to review* lists whatever the reader could not understand.

![Overview](docs/screenshots/02-overview.png)

### 3. Sources
Every source table read by the project, whether it is declared in YAML, which models read it and which columns are used (including columns reached through `SELECT *`). When the project has them, the table also shows column types, freshness thresholds / last results and tags.

Seeds: when a seed loads the table of a declared source (the source's identifier is the seed's table name, and the same schema when the manifest gives both), the seed is linked to that source, so downstream models, impact and the graph follow it. A project with no source table and only seeds says so in the header, the overview and the exports, instead of showing "0 source tables".

![Sources](docs/screenshots/03-sources.png)

### 4. Models & columns
Pick a model: path, materialization (and the incremental strategy for incremental models), warehouse table name (alias), tags, inputs, outputs, and every column with its type, expression, transformation kind, description and tests. Click a column to trace it.

![Models and columns](docs/screenshots/04-models-and-columns.png)

### 5. Model lineage
The graph of how models are linked, from sources to final models. Focus on one model to see only its upstream and downstream; click a node to highlight its lineage. Switch the labels between model names and table names when some models use an `alias`.

![Model lineage](docs/screenshots/05-model-lineage.png)

### 6. Column lineage
Choose a final model and a column: the graph goes back through every intermediate model to the raw source columns, with the transformations met on the way. Under the graph, *Where this column comes from* explains it in plain language: a summary sentence, the calculation with its code when the column is computed (window function, concat, `UNION` of several queries…), and the journey of each source column step by step. A *Data types* view shows the type at each step when it is known.

If a column reads a column that no longer exists in its input (renamed or removed upstream), it is shown as **broken lineage** in red, with the missing reference, so you can fix it before dbt fails.

![Column lineage](docs/screenshots/06-column-lineage.png)

### 7. Impact analysis
"If this changes, what is affected?" Pick a source table or a model (and optionally one column). You get the models upstream and downstream (0 when there are none), grouped by level with a filter, the final models reached, the columns affected and the exposures downstream. For a final model, the page says plainly that nothing in the project is affected.

![Impact analysis](docs/screenshots/07-impact-analysis.png)

### 8. Test generator
The *Test generator* tab (and a box on the Overview when tests are missing) counts the source tables, models and columns that have no test. **Generate tests** then proposes only tests that can catch a real problem, each with the reason it was proposed:
- `unique` + `not_null` on probable keys: the incremental `unique_key`, a `generate_surrogate_key` column, a column named after the model or the table (`orders` → `order_id`, and the warehouse forms `id_order`, `cd_site`, `code_site`, `num_order`, marked *probable*), or the column a `GROUP BY` groups on (`dbt_utils.unique_combination_of_columns` when it groups on several);
- on **source tables** too, under `sources:` in the file where each source is declared: their keys, and `relationships` between source tables (`to: source('raw', 'sites')`). A key that a model only copies from the table it reads (alone, or with joins that each meet one row on the key of the joined table) is tested once, where it starts, not again in every model;
- `relationships` when a column has the name of the key of another model or source table (the ones it reads come first), but not on a plain copy of a column already checked;
- `accepted_values` on a column when a `CASE` further down only knows some of its values (`case when status = 'placed' ...`): a new value would fall through the `CASE`. With an `ELSE`, the test is proposed but not chosen.

Nothing is proposed on descriptive columns, on what the SQL already guarantees (the output of a `CASE`, `COALESCE(x, 0)`, a `COUNT`) or on what an existing test already covers. Ephemeral models are left out (dbt cannot test them).

**Keys**: the page lists the key of every table and model, how it was found, and lets you correct it: choose another column, tick several columns when the key is a combination (`dbt_utils.unique_combination_of_columns` plus `not_null` on each column), say there is none, or go back to the detected key. Tables and models without a recognised key come first. A table joined on several columns together, or a query grouped by a few columns, is proposed a composite key, marked *probable*. The page never says everything is tested when it simply found no key.

**Sources or models**: the proposed tests are listed by category, with a counter and buttons to tick or untick a whole category. *Do not test the sources* removes the source tables in one click; their keys are then tested on the models that read them, so nothing is lost.

**Kinds of tests**: tick the kinds you want to generate; only those are listed and written in the YAML. The recommended ones are ticked at first, with *Recommended*, *Choose all* and *Choose none* buttons. Each test can still be ticked or unticked on its own.
- `unique`, `not_null`, `unique_combination_of_columns` (dbt_utils), `relationships`, `accepted_values`: as above.
- *dbt contract* (recommended): `data_type` on every column of the final models and `contract: enforced: true`. dbt checks all the types when it builds the model and stops the build if one changes. It needs the real types (`target/catalog.json` or `data_type` already in the YAML) and the same columns in the YAML and the SQL; the page says which models cannot have one and why.
- *Type tests* (not ticked at first): one `dbt_expectations.expect_column_values_to_be_of_type` per column of the final models, a failed test instead of a stopped build, one query per column. They can be ticked together with the contract. Not chosen when the project does not install `dbt_expectations`.

Tick or untick each test, then download:
- a new `models/_generated_tests.yml` for the models that have no YAML entry yet;
- for source tables, the file where the source is declared, with the tests added under the table;
- for the models already described in a YAML file, that same file with the new lines added (dbt refuses two entries for the same model). The lines already there are kept as they are, comments included; the page shows only the added lines, highlighted. Several files come as one `.zip`. If a file has a layout the page does not rewrite safely, the lines are shown to paste by hand.

The YAML uses the key your project uses (`tests` or `data_tests`, else the one of your dbt version) and puts the test arguments under `arguments:` from dbt 1.10. Nothing is sent anywhere: it all runs in the browser.

![Test generator](docs/screenshots/12-test-generator.png)

### 9. Compare two versions
Choose a previous and a new version of the project (folder or `.zip`).

![Compare start](docs/screenshots/09-compare-start.png)

The result lists added / removed / changed models, columns added or removed, changed lineage, broken lineage (with the column that is no longer found), type and incremental-strategy changes, model and column description changes, possibly breaking changes, and the downstream models to re-check. When both versions have the same project name, each one is named by its folder or `.zip`. Download it as Markdown or CSV.

![Compare result](docs/screenshots/10-compare-result.png)

### 10. Export
The Export tab is organised in three blocks:
- **Documentation to read or share**: interactive HTML, Markdown, HTML report.
- **Excel workbook** (example: [`docs/example_shop_analytics.xlsx`](docs/example_shop_analytics.xlsx)): one `.xlsx` file with 7 sheets: *Summary* (key figures, clickable list of sheets, colour legend), *Models*, *Columns*, *Sources*, *Relationships*, *Lineage (final models)* and *Lineage (all models)*. Coloured headers, rows banded per model, colours by layer / materialization / transformation kind / freshness status, frozen header row and filters on every column.
- **Data for later**: full JSON.

![Export](docs/screenshots/08-export.png)

### 11. Search
The field at the top of every page (shortcut `/` or Ctrl+K) searches the whole project at once: **models, source tables, columns, tags, descriptions and the SQL code**. Results are grouped by type with the matching text highlighted. Use the arrow keys to move, a preview on the right shows where it is and how a column is built (or the lines of code around a match), and **Open** goes to the right page: the model sheet, the column lineage or the list filtered by tag.

- **Exact** (default) looks for what you typed, ignoring case and accents. **Tolerant** also accepts missing letters (`anomgaz` finds `anomalie_gaz`).
- It works the same in the shared interactive HTML. If you unticked *Include the SQL code* when exporting, the code is not in the file and is not searched (the page says so).

![Search](docs/screenshots/11-search.png)

### 12. Language (English / French)
The **EN / FR** buttons at the top right switch the whole interface between English (default) and French. The choice is remembered in the browser for the next visit. Everything runs locally: no text is sent to a translation service.

The exports follow the chosen language: Markdown, HTML report, Excel workbook (sheet names, titles, column names), CSV files and the comparison report. CSV and Excel column names stay in `snake_case` (in French without accents, for example `table_source`) so scripts can still read them. A few things stay as they are on purpose:
- model, source, column and table names, and dbt terms (`ref`, `source`, `seed`, `manifest`, materializations, layer names such as staging or marts);
- the JSON export, which is a data format for scripts: its keys and values stay in English;
- the short transformation codes in the exported lineage cells (`direct`, `rename`, `aggregation`...), so filters and scripts keep working.

The shared interactive HTML opens in the language that was active when it was exported; the reader can switch it.

## Share it with someone (interactive HTML)
After loading a project, click **Share as interactive HTML** (or the *Export* tab). You get ONE `.html` file with the whole documentation inside: overview, graphs, models and columns, column lineage, impact analysis, search, exports (and the comparison if you started from one). Send it by email or Teams; the recipient double-clicks it, nothing to install, nothing uploaded. Untick "Include the SQL code" if the SQL must not be shared.

## Use it
1. Open `index.html` (Chrome or Edge), or the hosted copy if you deployed it (see below).
2. Choose **Document a project**, then **Select folder** or **Select .zip** (or drag the folder or the `.zip` onto the page). The folder, or the archive, must contain `dbt_project.yml`. Archives are unpacked in the browser; nothing is uploaded.
3. Browse the tabs. Click a column in *Models & columns* to trace it.

**Recent projects** (start screen): tick *Remember projects in this browser* to reopen your last 8 projects without loading them again. It is off by default because the saved copy contains the SQL code; it stays in this browser only (IndexedDB) and unticking it forgets everything saved. Two projects with the same name opened from different folders or `.zip` files are kept separately.

Reads: `dbt_project.yml`, `models/**/*.sql`, `*.yml` (sources, models, seeds, snapshots, exposures), `seeds/*.csv` (header only), `snapshots/*.sql`. It ignores `dbt_packages/`, `logs/`, `.git/` and `target/` except the dbt artifacts below.

### More precise results with the dbt artifacts (optional)
Keep the `target/` folder in the project you load:
- `target/manifest.json`: compiled SQL (macros already resolved), aliases and schemas, incremental strategy, tags, source freshness thresholds, tests, exposures.
- `target/catalog.json` (`dbt docs generate`): real column types of models and sources.
- `target/sources.json` (`dbt source freshness`): last freshness status of each source.

Without them the tool still works from the SQL and YAML; it only shows what it can determine and leaves the rest empty.

## How the lineage is computed
A built-in SQL reader (Snowflake-friendly) parses each model after resolving Jinja (`ref`, `source`, `config`, `var`, `{% if %}`, `{% for %}`, `dbt_utils.star`, macros with column-name strings such as `generate_surrogate_key`). It handles CTEs, subqueries, joins (ON / USING), UNION, window functions, `SELECT *` (with EXCLUDE / REPLACE / RENAME), casts, `::` and JSON paths, `FLATTEN`.

Good to know:
- It is **static analysis, not dbt compilation**. Macros it does not know are shown as `macro` and only their quoted column names are followed. Columns whose name is built by Jinja are flagged *dynamic*.
- `{% for %}` loops over a literal list or a `{% set %}` list are expanded (with `loop.last` / `loop.first`). A loop over a macro result (for example `get_column_values`) can only be known by running dbt: it is reported once and `target/manifest.json` gives the exact columns.
- Models switched off with `enabled=false` (in the SQL `config()`, the YAML or `dbt_project.yml`) are left out, as dbt does.
- Descriptions written as `{{ doc('name') }}` are read from the `{% docs %}` blocks of the `.md` files. Quoted identifiers (`"Order ID"`) keep their spelling.
- Filters (WHERE / GROUP BY / JOIN keys) do not create column lineage; join keys appear in **Relationships**.
- `count(*)` has no column parent, but it depends on the rows of the tables it reads: the impact of a table or a model reaches it (the impact of a single column does not). A column that exists in several inputs and is not qualified is marked **ambiguous** (dashed edge).
- `SELECT *` over a source with no declared columns cannot list its columns: declare them in YAML, or they are discovered from the columns later models use.
- Anything it could not understand is listed under *Things to review* (Overview tab) and in each model, so you know where to double-check.

## Files
- `index.html`, `css/app.css`, `js/app.js` (interface), `js/graph.js` (SVG graph), `js/i18n.js` (English / French texts), `js/search.js` (search), `js/sqlhl.js` (SQL colouring), `js/unzip.js` (reads .zip files), `js/recent.js` (recent projects)
- `js/yaml.js`, `js/sql.js`, `js/lineage.js`, `js/manifest.js`, `js/project.js` (analysis engine), `js/diff.js` (comparison), `js/testgen.js` (test generator), `js/exporters.js`
- `sample_project/` sample dbt project used by the tests
- `tests/run.js`, `tests/edge.js`, `tests/manifest.js`, `tests/features.js`, `tests/tags.js`, `tests/csv.js`, `tests/review.js`, `tests/search.js`, `tests/unzip.js`, `tests/codediff.js`, `tests/i18n.js`, `tests/recent.js`, `tests/sqlhl.js`, `tests/testgen.js` (run each with `node tests/<file>.js`)
- `docs/screenshots/` the images used in this README, `docs/demo/` the demo video
- `og-image.png` the picture shown when the link is shared (LinkedIn, Teams, Slack)
- `js/assets.js` (generated, needed for sharing: run `node tools/build-assets.js` after you change any interface file)
- `tools/serve.js` optional local server (`node tools/serve.js`, then http://localhost:4000)

## Deploy it (optional)
It is a static site: no build step. On Vercel, import the repository with Framework "Other" and no build command. `.vercelignore` keeps the sample project, tests, tools and screenshots out of the deployment.

## Ideas for later
AI-written descriptions (only for non-confidential projects), Git history of the documentation, `run_results.json` (durations and statuses).
