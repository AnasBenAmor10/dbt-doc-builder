/* Exports: Markdown, standalone HTML report, CSV files and JSON. */
(function (root) {
  "use strict";
  const P = (root.DbtDoc && root.DbtDoc.project) || require("./project.js");

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const md = (s) => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const csvCell = (v) => { const s = String(v == null ? "" : v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const toCsv = (headers, rows) => [headers.join(",")].concat(rows.map((r) => headers.map((h) => csvCell(r[h])).join(","))).join("\r\n");
  const relLabel = (rel) => (rel.startsWith("model:") ? rel.slice(6) : rel.startsWith("source:") ? rel.slice(7) : rel.replace(/^ext:/, ""));
  const depLabel = (d) => `${relLabel(d.rel)}.${d.col}`;

  function leavesOf(result, model, col) {
    return P.traceColumn(result, model, col, 300).leaves.map((l) => `${l.label}.${l.col}`).sort();
  }

  function columnRows(result) {
    const rows = [];
    result.models.filter((m) => m.kind !== "seed").forEach((m) => m.columns.forEach((c) => rows.push({
      model: m.name, layer: m.layer, column: c.name, data_type: c.dataType || "", description: c.description || "", origin: c.origin,
      transformation: c.kind, expression: c.expr || "", direct_parents: c.deps.map(depLabel).join("; "), source_columns: leavesOf(result, m.name, c.name).join("; "),
      tests: (c.tests || []).map((t) => t.name).join("; "),
    })));
    return rows;
  }

  const COLUMN_HEADERS = ["model", "layer", "column", "data_type", "description", "origin", "transformation", "expression", "direct_parents", "source_columns", "tests"];
  const LINEAGE_HEADERS = ["model", "column", "sourceTable", "sourceColumn", "path", "tablePath", "types", "transformations", "expression"];

  function modelRows(result) {
    return result.models.map((m) => ({
      model: m.name, table_name: m.tableName || m.name, tags: (m.tags || []).join("; "), type: m.kind, layer: m.layer, materialization: m.materialization, incremental_strategy: m.incremental ? m.incremental.effective + (m.incremental.isDefault ? " (default)" : "") : "", unique_key: m.uniqueKey || "", path: m.path, columns: m.columns.length,
      upstream_models: m.upstream.join("; "), upstream_sources: m.upstreamSources.map((s) => s.slice(7)).join("; "), downstream_models: m.downstream.join("; "),
      upstream_count: m.upstream.length + m.upstreamSources.length, downstream_count: m.downstream.length, all_upstream_models: m.transitiveUpstream || 0, all_downstream_models: m.transitiveDownstream || 0,
      is_final: m.isFinal ? "yes" : "no", depth: m.depth, description: m.description,
    }));
  }
  const MODEL_HEADERS = ["model", "table_name", "tags", "type", "layer", "materialization", "incremental_strategy", "unique_key", "path", "columns", "upstream_models", "upstream_sources", "downstream_models", "upstream_count", "downstream_count", "all_upstream_models", "all_downstream_models", "is_final", "depth", "description"];

  function sourceRows(result) {
    return result.sources.map((s) => ({ source: s.source, table: s.table, database: s.database, schema: s.schema, declared: s.declared ? "yes" : "no", used_by: s.usedBy.join("; "), columns_used: s.usedColumns.join("; "), tags: (s.tags || []).join("; "), freshness_warn_after: s.freshness ? s.freshness.warnAfter : "", freshness_error_after: s.freshness ? s.freshness.errorAfter : "", loaded_at_field: s.loadedAtField || "", last_freshness_status: s.freshnessResult ? s.freshnessResult.status : "", last_loaded_at: s.freshnessResult ? s.freshnessResult.maxLoadedAt : "", description: s.description }));
  }
  const SOURCE_HEADERS = ["source", "table", "database", "schema", "declared", "used_by", "columns_used", "tags", "freshness_warn_after", "freshness_error_after", "loaded_at_field", "last_freshness_status", "last_loaded_at", "description"];

  function relationshipRows(result) {
    return result.relationships.map((r) => ({ model: r.model, kind: r.kind, join_type: r.joinType, joined_table: r.joinedTable, left: r.left.join(", "), right: r.right.join(", "), condition: r.condition }));
  }
  const REL_HEADERS = ["model", "kind", "join_type", "joined_table", "left", "right", "condition"];

  function toJson(result) {
    return JSON.stringify({
      project: result.project, stats: result.stats, sources: result.sources,
      models: result.models.map((m) => ({ ...m, sql: undefined, columns: m.columns.map((c) => ({ ...c, sourceColumns: leavesOf(result, m.name, c.name) })) })),
      edges: result.edges, relationships: result.relationships, exposures: result.exposures, warnings: result.warnings,
    }, null, 2);
  }

  function toMarkdown(result) {
    const s = result.stats, L = [];
    L.push(`# dbt documentation: ${result.project.name}`, "");
    L.push("## Statistics", "");
    L.push("| Metric | Value |", "|---|---|");
    [["Models", s.models], ["Snapshots", s.snapshots], ["Seeds", s.seeds], ["Source tables (declared / used)", `${s.sourceTables} / ${s.sourceTablesUsed}`], ["Columns (models)", s.columns], ["Columns documented", `${s.columnsDocumented} / ${s.columns}`], ["Tests", s.tests], ["Final models", s.finalModels], ["Longest chain (models)", s.maxDepth], ["Dependencies (edges)", s.edges], ["Join relationships", s.relationships]]
      .forEach(([k, v]) => L.push(`| ${k} | ${v} |`));
    L.push("", "Models by layer: " + Object.entries(s.byLayer).map(([k, v]) => `${k} ${v}`).join(", "), "", "Models by materialization: " + Object.entries(s.byMaterialization).map(([k, v]) => `${k} ${v}`).join(", "), "");
    L.push("## Sources used", "", "| Source table | Used by | Columns used |", "|---|---|---|");
    result.sources.forEach((x) => L.push(`| ${md(x.source + "." + x.table)}${x.declared ? "" : " (not declared)"} | ${md(x.usedBy.join(", ") || "unused")} | ${md(x.usedColumns.join(", "))} |`));
    L.push("", "## Models", "");
    result.models.forEach((m) => {
      L.push(`### ${m.name}`, "", `- Type: ${m.kind} | Table: ${m.relationName || m.tableName || m.name}${m.aliased ? " (alias)" : ""} | Layer: ${m.layer} | Tags: ${(m.tags || []).join(", ") || "-"} | Materialization: ${m.materialization}${m.incremental ? " (" + (m.incremental.effective || "default strategy") + (m.incremental.isDefault ? ", default" : "") + (m.uniqueKey ? ", unique_key: " + m.uniqueKey : "") + ")" : ""} | File: \`${m.path}\``);
      if (m.description) L.push(`- Description: ${md(m.description)}`);
      L.push(`- Built from: ${[...m.upstream, ...m.upstreamSources.map((x) => x.slice(7))].join(", ") || "nothing (seed)"}`, `- Used by: ${m.downstream.join(", ") || "none (final model)"}`, "");
      if (m.kind === "seed") { L.push("Columns: " + m.columns.map((c) => c.name).join(", "), ""); return; }
      L.push("| Column | Type | Transformation | Expression | Direct parents | Source columns | Description |", "|---|---|---|---|---|---|---|");
      m.columns.forEach((c) => L.push(`| ${md(c.name)} | ${md(c.dataType)} | ${md(c.kind)} | \`${md((c.expr || "").slice(0, 120))}\` | ${md(c.deps.map(depLabel).join(", "))} | ${md(leavesOf(result, m.name, c.name).join(", "))} | ${md(c.description)} |`));
      L.push("");
    });
    L.push("## How models are linked (joins and relationship tests)", "", "| Model | Type | Joined with | Left | Right |", "|---|---|---|---|---|");
    result.relationships.forEach((r) => L.push(`| ${md(r.model)} | ${md(r.joinType)} | ${md(r.joinedTable)} | ${md(r.left.join(", "))} | ${md(r.right.join(", "))} |`));
    L.push("", "## Column lineage: sources to final models", "", "| Final model | Column | Source column | Path |", "|---|---|---|---|");
    P.lineageRows(result, true).forEach((r) => L.push(`| ${md(r.model)} | ${md(r.column)} | ${md(r.sourceTable ? r.sourceTable + "." + r.sourceColumn : "(none)")} | ${md(r.path)} |`));
    L.push("");
    return L.join("\n");
  }

  function toHtml(result) {
    const s = result.stats;
    const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const chips = (arr) => arr.map((x) => `<span class="chip">${esc(x)}</span>`).join(" ") || "-";
    const sections = [];
    sections.push(`<h2>Statistics</h2><div class="cards">${[["Models", s.models], ["Snapshots", s.snapshots], ["Seeds", s.seeds], ["Source tables used", `${s.sourceTablesUsed}/${s.sourceTables}`], ["Columns", s.columns], ["Tests", s.tests], ["Final models", s.finalModels], ["Longest chain", s.maxDepth]].map(([k, v]) => `<div class="card"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("")}</div>`);
    sections.push(`<h2>Sources used</h2>${table(["Source table", "Used by", "Columns used"], result.sources.map((x) => [esc(`${x.source}.${x.table}`) + (x.declared ? "" : " <i>(not declared)</i>"), chips(x.usedBy), chips(x.usedColumns)]))}`);
    sections.push("<h2>Models</h2>" + result.models.map((m) => {
      const head = `<h3 id="m-${esc(m.name)}">${esc(m.name)} <small>${esc(m.kind)} · ${esc(m.layer)} · ${esc(m.materialization)}${m.incremental ? " (" + esc(m.incremental.effective || "default") + ")" : ""}</small></h3><p class="meta">${esc(m.path)}</p>${m.description ? `<p>${esc(m.description)}</p>` : ""}<p><b>Built from:</b> ${chips([...m.upstream, ...m.upstreamSources.map((x) => x.slice(7))])}<br><b>Used by:</b> ${chips(m.downstream)}</p>`;
      if (m.kind === "seed") return head + `<p>Columns: ${chips(m.columns.map((c) => c.name))}</p>`;
      return head + table(["Column", "Type", "Transformation", "Expression", "Direct parents", "Source columns", "Description"], m.columns.map((c) => [`<b>${esc(c.name)}</b>`, esc(c.dataType), esc(c.kind), `<code>${esc((c.expr || "").slice(0, 160))}</code>`, chips(c.deps.map(depLabel)), chips(leavesOf(result, m.name, c.name)), esc(c.description)]));
    }).join(""));
    sections.push(`<h2>How models are linked</h2>${table(["Model", "Type", "Joined with", "Left", "Right"], result.relationships.map((r) => [esc(r.model), esc(r.joinType), esc(r.joinedTable), chips(r.left), chips(r.right)]))}`);
    sections.push(`<h2>Column lineage: sources to final models</h2>${table(["Final model", "Column", "Source column", "Path"], P.lineageRows(result, true).map((r) => [esc(r.model), esc(r.column), esc(r.sourceTable ? `${r.sourceTable}.${r.sourceColumn}` : "(none)"), `<code>${esc(r.path)}</code>`]))}`);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>dbt documentation: ${esc(result.project.name)}</title><style>
body{font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;margin:32px auto;max-width:1200px;padding:0 20px;color:#17231e}h1{margin-bottom:0}h2{margin-top:40px;border-bottom:2px solid #c9ef74;padding-bottom:4px}h3 small{font-weight:400;color:#58665e;font-size:12px}
table{border-collapse:collapse;width:100%;margin:10px 0 24px;font-size:12.5px}th,td{border:1px solid #d7ddd4;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f3f5ef}code{font-size:11.5px;color:#444}
.chip{display:inline-block;background:#eef4e3;border-radius:10px;padding:0 8px;margin:1px 2px;font-size:11.5px}.cards{display:flex;flex-wrap:wrap;gap:10px}.card{border:1px solid #d7ddd4;border-radius:10px;padding:10px 16px;min-width:110px}.card b{display:block;font-size:22px}.card span{color:#58665e;font-size:12px}.meta{color:#58665e;margin-top:-8px}
</style></head><body><h1>dbt documentation: ${esc(result.project.name)}</h1><p class="meta">Generated locally from the dbt project files.</p>${sections.join("")}</body></html>`;
  }

  /* Self-contained interactive page: same interface, project data embedded, no file picker. Needs js/assets.js (see tools/build-assets.js). */
  function toViewerHtml(result, opts) {
    const A = root.DbtDocAssets;
    if (!A) throw new Error("Viewer assets are missing (run node tools/build-assets.js).");
    const data = JSON.stringify(P.serialize(result, opts)).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
    const inline = (code) => String(code).replace(/<\/script/gi, "<\\/script");
    return `<!doctype html>\n<html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>dbt documentation: ${esc(result.project.name)}</title>\n<style>${A.css}</style></head>\n<body>${A.body}\n<script id="dbt-data" type="application/json">${data}</script>\n` +
      ["project", "diff", "exporters", "graph"].map((k) => `<script>${inline(A.scripts[k])}</script>`).join("\n") +
      `\n<script>window.DbtDocData = JSON.parse(document.getElementById("dbt-data").textContent);</script>\n<script>${inline(A.scripts.app)}</script></body></html>`;
  }

  const api = { toViewerHtml, toMarkdown, toHtml, toJson, toCsv, columnRows, COLUMN_HEADERS, LINEAGE_HEADERS, modelRows, MODEL_HEADERS, sourceRows, SOURCE_HEADERS, relationshipRows, REL_HEADERS, esc, depLabel, relLabel };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.exporters = api;
})(typeof window !== "undefined" ? window : globalThis);
