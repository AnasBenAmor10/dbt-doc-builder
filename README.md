# dbt Documentation Builder

Give it a dbt project folder, get the documentation:

- **Sources used** by the project and, for each, the models and columns that read it
- **Statistics**: number of models (by layer and materialization), seeds, snapshots, tests, documentation coverage, longest chain, most impactful models
- **How models are linked**: `ref()` / `source()` dependencies (graph) and the **join conditions** found in the SQL, plus YAML `relationships` tests
- **Columns per model**: type, expression, transformation kind (direct, rename, expression, aggregation, window, macro...), description, tests
- **Column lineage**: from raw source columns, through every intermediate model, up to the final models (graph, paths, CSV)
- **Exports**: Markdown, standalone HTML report, CSV (lineage, columns, models, sources, relationships), JSON

Everything runs **in your browser**. No install, no upload, no AI service: files never leave your PC, which makes it safe for client projects.

## Share it with someone (interactive HTML)
After loading a project, click **Share as interactive HTML** (or the *Export* tab). You get ONE `.html` file with the whole documentation inside: overview, graph, models and columns, column lineage, search, exports. Send it by email or Teams; the recipient double-clicks it, nothing to install, nothing uploaded. Untick "Include the SQL code" if the SQL must not be shared.

## Use it
The start screen asks what you want to do: **Document a project** (one folder, everything below) or **Compare two versions** (previous + new folder or snapshot, then *Compare*). Clicking the logo goes back to this screen.
1. Double-click `index.html` (Chrome or Edge).
2. Click **Open dbt project folder** (or drag the folder onto the page). Pick the folder that contains `dbt_project.yml`.
3. Browse the tabs. Click a column in *Models & columns* to trace it.

Reads: `dbt_project.yml`, `models/**/*.sql`, `*.yml` (sources, models, seeds, snapshots, exposures), `seeds/*.csv` (header only), `snapshots/*.sql`. It ignores `target/`, `dbt_packages/`, `logs/`, `.git/`.

## How the lineage is computed
A built-in SQL reader (Snowflake-friendly) parses each model after resolving Jinja (`ref`, `source`, `config`, `var`, `{% if %}`, `{% for %}`, `dbt_utils.star`, macros with column-name strings such as `generate_surrogate_key`). It handles CTEs, subqueries, joins (ON / USING), UNION, window functions, `SELECT *` (with EXCLUDE / REPLACE / RENAME), casts, `::` and JSON paths, `FLATTEN`.

Good to know:
- It is **static analysis, not dbt compilation**. Macros it does not know are shown as `macro` and only their quoted column names are followed. Columns whose name is built by Jinja are flagged *dynamic*.
- Filters (WHERE / GROUP BY / JOIN keys) do not create column lineage; join keys appear in **Relationships**.
- `count(*)` has no column parent. A column that exists in several inputs and is not qualified is marked **ambiguous** (dashed edge).
- `SELECT *` over a source with no declared columns cannot list its columns: declare them in YAML, or they are discovered from the columns later models use.
- Anything it could not understand is listed under *Things to review* (Overview tab) and in each model, so you know where to double-check.

## Files
- `index.html`, `css/app.css`, `js/app.js` (interface), `js/graph.js` (SVG graph)
- `js/yaml.js`, `js/sql.js`, `js/lineage.js`, `js/project.js` (analysis engine), `js/exporters.js`
- `sample_project/` sample dbt project used by the tests
- `tests/run.js`, `tests/edge.js` (`node tests/run.js` checks the lineage on the demo project)
- `js/assets.js` (generated, needed for sharing: run `node tools/build-assets.js` after you change any interface file)
- `tools/serve.js` optional local server (`node tools/serve.js`, then http://localhost:4000)

## Ideas for later
Use `target/manifest.json` / compiled SQL when available, AI-written descriptions (only for non-confidential projects), Git history of the documentation, publish as a static site.
