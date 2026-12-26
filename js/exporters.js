/* Exports: Markdown, standalone HTML report, CSV files and JSON. */
(function (root) {
  "use strict";
  const P = (root.DbtDoc && root.DbtDoc.project) || require("./project.js");
  const I = (root.DbtDoc && root.DbtDoc.i18n) || require("./i18n.js");
  const tr = (s, v) => I.t(s, v); // exports follow the language chosen in the interface (English by default)

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const md = (s) => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const csvCell = (v, sep) => { const s = String(v == null ? "" : v); return s.includes(sep || ",") || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const snake = (h) => String(h).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase(); // every CSV uses the same column naming: snake_case
  const toCsv = (headers, rows, opts) => { const sep = (opts && opts.sep) || ","; return [headers.map((h) => csvCell(I.header(snake(h)), sep)).join(sep)].concat(rows.map((r) => headers.map((h) => csvCell(r[h], sep)).join(sep))).join("\r\n"); };

  /* ---- minimal ZIP writer (no compression), so the browser needs no library */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) { // files: [{ name, text }] -> Uint8Array
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    files.forEach((f) => {
      const name = enc.encode(f.name), data = f.bytes || enc.encode(f.text), crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    });
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]), out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let p = 0; all.forEach((b) => { out.set(b, p); p += b.length; });
    return out;
  }

  /* ---- Excel workbook (.xlsx): several coloured sheets. An .xlsx is a ZIP of XML files, written by hand so no library is needed. */
  const PAL = { blue: ["DBEAFE", "1E40AF"], purple: ["EDE9FE", "5B21B6"], green: ["DCFCE7", "166534"], amber: ["FEF3C7", "92400E"], red: ["FEE2E2", "991B1B"], gray: ["F3F4F6", "374151"], teal: ["CCFBF1", "115E59"], pink: ["FCE7F3", "9D174D"], orange: ["FFEDD5", "9A3412"], indigo: ["E0E7FF", "3730A3"] };
  const pal = (name) => (PAL[name] ? { fill: PAL[name][0], fc: PAL[name][1], b: true } : null);
  const LAYER_COLORS = [["stg", "blue"], ["stage", "blue"], ["staging", "blue"], ["base", "blue"], ["int", "purple"], ["intermediate", "purple"], ["mart", "green"], ["marts", "green"], ["final", "green"], ["seed", "gray"], ["snapshot", "orange"]];
  const layerColor = (l) => { const k = String(l || "").toLowerCase(); const hit = LAYER_COLORS.find((x) => k === x[0] || k.startsWith(x[0])); if (hit) return pal(hit[1]); if (!k) return null; let h = 0; for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return pal(["teal", "pink", "amber", "indigo"][h % 4]); };
  const MAT_COLORS = { table: "blue", view: "teal", incremental: "green", ephemeral: "gray", snapshot: "orange", seed: "gray" };
  const KIND_RULES = [["ambiguous", "red"], ["unknown", "red"], ["aggregation", "purple"], ["window", "indigo"], ["macro", "pink"], ["union", "orange"], ["subquery", "orange"], ["cast", "amber"], ["expression", "amber"], ["rename", "teal"], ["direct", "green"], ["constant", "gray"]];
  const kindColor = (v) => { const s = String(v || "").toLowerCase(); const hit = KIND_RULES.find((x) => s.includes(x[0])); return hit ? pal(hit[1]) : null; };
  const yesNo = (v) => (/^(yes|true|oui)$/i.test(v) ? pal("green") : /^(no|false|non)$/i.test(v) ? pal("red") : null);
  const statusColor = (v) => ({ pass: pal("green"), warn: pal("amber"), error: pal("red") }[String(v || "").toLowerCase()] || null);
  const count0 = (v) => (v === 0 ? { fc: "9CA3AF", al: "center" } : { al: "center", b: true });

  const xe = (s) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const colRef = (n) => { let s = ""; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

  function xlsx(sheets) { // sheets: [{ name, tab, cols:[width], rows:[[{v, s, link}]], merges:[], freeze, filter }]
    const fonts = [], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"], xfs = [];
    const reg = (arr, xml) => { let i = arr.indexOf(xml); if (i < 0) { arr.push(xml); i = arr.length - 1; } return i; };
    reg(fonts, '<font><sz val="10"/><color rgb="FF1F2937"/><name val="Calibri"/></font>');
    const line = '<color rgb="FFD1D5DB"/>', bd = `<border><left style="thin">${line}</left><right style="thin">${line}</right><top style="thin">${line}</top><bottom style="thin">${line}</bottom><diagonal/></border>`;
    const memo = new Map();
    const style = (d) => {
      d = d || {}; const key = JSON.stringify(d); if (memo.has(key)) return memo.get(key);
      const f = reg(fonts, `<font>${d.b ? "<b/>" : ""}${d.i ? "<i/>" : ""}<sz val="${d.sz || 10}"/><color rgb="FF${d.fc || "1F2937"}"/><name val="Calibri"/></font>`);
      const fl = d.fill ? reg(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${d.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      const b = d.bd === false ? 0 : reg(borders, bd);
      const al = `<alignment vertical="${d.va || "top"}"${d.al ? ` horizontal="${d.al}"` : ""}${d.wrap ? ' wrapText="1"' : ""}/>`;
      const id = reg(xfs, `<xf numFmtId="0" fontId="${f}" fillId="${fl}" borderId="${b}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${al}</xf>`);
      memo.set(key, id); return id;
    };
    style({ bd: false }); // xf 0 = default
    const sheetXml = sheets.map((sh) => {
      const rows = sh.rows.map((cells, ri) => {
        const r = ri + 1;
        return `<row r="${r}"${sh.heights && sh.heights[ri] ? ` ht="${sh.heights[ri]}" customHeight="1"` : ""}>${cells.map((c, ci) => {
          const ref = colRef(ci) + r, s = style(c && c.s), v = c ? c.v : "";
          if (typeof v === "number" && isFinite(v)) return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
          const t = String(v == null ? "" : v).slice(0, 32000);
          return t === "" ? `<c r="${ref}" s="${s}"/>` : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xe(t)}</t></is></c>`;
        }).join("")}</row>`;
      }).join("");
      const links = [];
      sh.rows.forEach((cells, ri) => cells.forEach((c, ci) => { if (c && c.link) links.push(`<hyperlink ref="${colRef(ci)}${ri + 1}" location="${xe(c.link)}" display="${xe(c.v)}"/>`); }));
      const lastCol = colRef(Math.max(0, sh.cols.length - 1));
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr>${sh.tab ? `<tabColor rgb="FF${sh.tab}"/>` : ""}</sheetPr><dimension ref="A1:${lastCol}${sh.rows.length}"/>`
        + `<sheetViews><sheetView showGridLines="0" workbookViewId="0">${sh.freeze ? `<pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/>` : ""}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>`
        + `<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows}</sheetData>`
        + `${sh.filter ? `<autoFilter ref="${sh.filter}"/>` : ""}${sh.merges && sh.merges.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}${links.length ? `<hyperlinks>${links.join("")}</hyperlinks>` : ""}<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/></worksheet>`;
    });
    const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const files = [
      { name: "[Content_Types].xml", text: `${H}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
      { name: "_rels/.rels", text: `${H}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: "xl/workbook.xml", text: `${H}<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xe(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", text: `${H}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    ];
    sheetXml.forEach((x, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, text: x }));
    files.push({ name: "xl/styles.xml", text: `${H}<styleSheet ${NS}><fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="${borders.length}">${borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` });
    return zip(files);
  }

  /* one data sheet: title bar, short description, coloured header, banded rows (the band changes with the group column), per-column colour rules */
  function tableSheet(def) { // { name, tab, head, title, about, headers:[{key,label,w,wrap,center,color(v,row)}], rows, group }
    const HDR = { b: true, fc: "FFFFFF", fill: def.head, wrap: true, va: "center" }, nCols = def.headers.length;
    const out = [], blank = (n, s) => Array.from({ length: n }, () => ({ v: "", s }));
    out.push([{ v: def.title, s: { b: true, sz: 15, fc: "FFFFFF", fill: def.head, va: "center", bd: false } }].concat(blank(nCols - 1, { fill: def.head, bd: false })));
    out.push([{ v: def.about, s: { i: true, fc: "4B5563", fill: "F9FAFB", va: "center", bd: false, wrap: true } }].concat(blank(nCols - 1, { fill: "F9FAFB", bd: false })));
    out.push(def.headers.map((h) => ({ v: h.label || I.header(snake(h.key)), s: HDR })));
    let band = 0, prev;
    def.rows.forEach((r) => {
      const g = def.group ? r[def.group] : null; if (def.group && g !== prev) { band ^= 1; prev = g; } else if (!def.group) band ^= 1;
      const bg = band ? "FFFFFF" : "F1F5F9";
      out.push(def.headers.map((h) => {
        const v = r[h.key], c = (h.color && h.color(v, r)) || {};
        return { v: v == null ? "" : v, s: Object.assign({ fill: bg, wrap: !!h.wrap }, h.center ? { al: "center" } : {}, c) };
      }));
    });
    const last = colRef(nCols - 1);
    return { name: def.name, tab: def.tab, cols: def.headers.map((h) => h.w || 16), rows: out, merges: [`A1:${last}1`, `A2:${last}2`], heights: { 0: 30, 1: 24, 2: 26 }, freeze: 3, filter: def.rows.length ? `A3:${last}${out.length}` : "" };
  }

  function workbook(result, allLineageRows) {
    const NAVY = "1E3A8A", GREEN = "065F46", SLATE = "1F2937";
    const H = (key, w, extra) => Object.assign({ key, w }, extra || {});
    const cat = result.models.length ? null : null; void cat;
    const modelsDef = {
      name: tr("Models"), tab: "2563EB", head: NAVY, title: tr("Models"), about: tr("One line per model. Colours: layer, materialization, final models. Use the filters on the header row."), group: null,
      headers: [H("model", 30, { color: () => ({ b: true }) }), H("layer", 14, { color: layerColor }), H("type", 11), H("materialization", 15, { color: (v) => pal(MAT_COLORS[String(v).toLowerCase()]) }), H("incremental_strategy", 20), H("unique_key", 18), H("table_name", 28), H("tags", 18),
        H("columns", 9, { center: true }), H("upstream_count", 11, { center: true, color: count0 }), H("downstream_count", 11, { center: true, color: count0 }), H("all_upstream_models", 12, { center: true, color: count0 }), H("all_downstream_models", 12, { center: true, color: count0 }),
        H("is_final", 9, { center: true, color: (v) => (v === tr("yes") ? pal("green") : { fc: "9CA3AF", al: "center" }) }), H("depth", 8, { center: true }), H("upstream_models", 40, { wrap: true }), H("upstream_sources", 36, { wrap: true }), H("downstream_models", 40, { wrap: true }), H("path", 40), H("description", 60, { wrap: true })],
      rows: modelRows(result),
    };
    const columnsDef = {
      name: tr("Columns"), tab: "2563EB", head: NAVY, title: tr("Columns"), about: tr("Every column of every model. Rows are banded per model. Colours: layer and transformation kind."), group: "model",
      headers: [H("model", 30, { color: () => ({ b: true }) }), H("layer", 14, { color: layerColor }), H("column", 28), H("data_type", 14), H("transformation", 15, { color: kindColor }), H("origin", 12), H("description", 50, { wrap: true }), H("expression", 55, { wrap: true }), H("direct_parents", 45, { wrap: true }), H("source_columns", 45, { wrap: true }), H("tests", 22)],
      rows: columnRows(result),
    };
    const sourcesDef = {
      name: tr("Sources"), tab: "EA580C", head: "9A3412", title: tr("Sources"), about: tr("Source tables read by the project, who uses them, freshness and tags. Green = declared in YAML, red = used but not declared."), group: "source",
      headers: [H("source", 20, { color: () => ({ b: true }) }), H("table", 26, { color: () => ({ b: true }) }), H("database", 16), H("schema", 16), H("declared", 10, { center: true, color: yesNo }), H("used_by", 40, { wrap: true }), H("columns_used", 50, { wrap: true }), H("tags", 16),
        H("freshness_warn_after", 14), H("freshness_error_after", 14), H("loaded_at_field", 16), H("last_freshness_status", 14, { center: true, color: statusColor }), H("last_loaded_at", 22), H("description", 50, { wrap: true })],
      rows: sourceRows(result),
    };
    const relDef = {
      name: tr("Relationships"), tab: "7C3AED", head: "5B21B6", title: tr("Relationships"), about: tr("Joins found in the SQL and relationship tests."), group: "model",
      headers: REL_HEADERS.map((k) => H(k, k === "condition" ? 55 : k === "model" ? 30 : 22, { wrap: k === "condition", color: k === "model" ? () => ({ b: true }) : k === "kind" ? (v) => (/test/i.test(v) ? pal("indigo") : pal("purple")) : null })),
      rows: relationshipRows(result),
    };
    const linHeaders = [H("model", 30, { color: () => ({ b: true }) }), H("column", 26), H("source_table", 28, { color: () => pal("orange") }), H("source_column", 24), H("path", 70, { wrap: true }), H("table_path", 50, { wrap: true }), H("types", 26), H("transformations", 24, { color: kindColor }), H("expression", 50, { wrap: true })];
    const linRows = (rows) => rows.map((r) => ({ model: r.model, column: r.column, source_table: r.sourceTable, source_column: r.sourceColumn, path: r.path, table_path: r.tablePath === r.path ? "" : r.tablePath, types: /^[?\s>-]*$/.test(r.types || "") ? "" : r.types, transformations: r.transformations, expression: r.expression }));
    const lin1 = { name: tr("Lineage (final models)"), tab: "059669", head: GREEN, title: tr("Column lineage: final models"), about: tr("Each column of a final model back to the raw source column it comes from, with the full path. Rows are banded per model."), group: "model", headers: linHeaders, rows: linRows(P.lineageRows(result, true)) };
    const lin2 = { name: tr("Lineage (all models)"), tab: "059669", head: GREEN, title: tr("Column lineage: all models"), about: tr("Same, for every model of the project."), group: "model", headers: linHeaders, rows: linRows(allLineageRows()) };
    const defs = [modelsDef, columnsDef, sourcesDef, relDef, lin1, lin2];
    const data = defs.map(tableSheet);

    // summary sheet
    const st = result.stats, TITLE = { b: true, sz: 18, fc: "FFFFFF", fill: SLATE, va: "center", bd: false }, Fill = { fill: SLATE, bd: false };
    const lab = { b: true, fill: "F3F4F6" }, num = { b: true, sz: 12, al: "center", fc: "1E3A8A" };
    const sumRows = [
      [{ v: result.project.name, s: TITLE }, { v: "", s: Fill }, { v: "", s: Fill }, { v: "", s: Fill }],
      [{ v: tr("dbt documentation · generated {date} by dbt Documentation Builder", { date: new Date().toISOString().slice(0, 10) }), s: { i: true, fc: "4B5563", fill: "F9FAFB", bd: false } }, { v: "", s: { fill: "F9FAFB", bd: false } }, { v: "", s: { fill: "F9FAFB", bd: false } }, { v: "", s: { fill: "F9FAFB", bd: false } }],
      [{ v: "", s: { bd: false } }],
      [{ v: tr("Key figures"), s: { b: true, sz: 12, fc: "FFFFFF", fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }],
    ];
    [["Models", st.models], ["Seeds", st.seeds], ["Snapshots", st.snapshots], ["Source tables", st.sourceTables], ["Columns", st.columns], ["Final models", st.finalModels], ["Tests", st.tests], ["Longest chain (models)", st.maxDepth]]
      .forEach(([k, v]) => sumRows.push([{ v: tr(k), s: lab }, { v: v == null ? 0 : v, s: num }]));
    sumRows.push([{ v: "", s: { bd: false } }]);
    sumRows.push([{ v: tr("Sheets in this workbook"), s: { b: true, sz: 12, fc: "FFFFFF", fill: NAVY, bd: false } }, { v: tr("Rows"), s: { b: true, fc: "FFFFFF", fill: NAVY, al: "center", bd: false } }, { v: tr("What it contains"), s: { b: true, fc: "FFFFFF", fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }]);
    defs.forEach((d, i) => { const tabc = data[i].tab; sumRows.push([{ v: d.name, link: `'${d.name}'!A1`, s: { b: true, fc: "FFFFFF", fill: tabc, va: "center" } }, { v: d.rows.length, s: { al: "center", b: true } }, { v: d.about, s: { wrap: true, fc: "374151" } }, { v: "", s: {} }]); });
    sumRows.push([{ v: "", s: { bd: false } }]);
    sumRows.push([{ v: tr("Colour legend"), s: { b: true, sz: 12, fc: "FFFFFF", fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }, { v: "", s: { fill: NAVY, bd: false } }]);
    const leg = (name, text, d) => sumRows.push([{ v: name, s: Object.assign({}, d, { al: "center" }) }, { v: "", s: {} }, { v: tr(text), s: { wrap: true, fc: "374151" } }, { v: "", s: {} }]);
    leg("staging", "Layer: staging / base models", pal("blue")); leg("intermediate", "Layer: intermediate models", pal("purple")); leg("marts", "Layer: marts / final models", pal("green"));
    leg("direct", "Column copied as is", pal("green")); leg("rename", "Column renamed", pal("teal")); leg("expression", "Calculation or cast", pal("amber")); leg("aggregation", "sum / count / group by", pal("purple")); leg("window", "Window function", pal("indigo")); leg("macro", "dbt macro", pal("pink")); leg("unknown", "Could not be determined", pal("red"));
    const summary = { name: tr("Summary"), tab: "111827", cols: [34, 12, 90, 4], rows: sumRows, merges: ["A1:D1", "A2:D2"], heights: { 0: 36, 1: 22 }, freeze: 0, filter: "" };
    return xlsx([summary].concat(data));
  }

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
  const LINEAGE_HEADERS = ["model", "column", "sourceTable", "sourceColumn", "path", "tablePath", "types", "transformations", "expression"]; // written as source_table, table_path... in the CSV

  function modelRows(result) {
    return result.models.map((m) => ({
      model: m.name, table_name: m.tableName || m.name, tags: (m.tags || []).join("; "), type: m.kind, layer: m.layer, materialization: m.materialization, incremental_strategy: m.incremental ? m.incremental.effective + (m.incremental.isDefault ? ` (${tr("default")})` : "") : "", unique_key: m.uniqueKey || "", path: m.path, columns: m.columns.length,
      upstream_models: m.upstream.join("; "), upstream_sources: m.upstreamSources.map((s) => s.slice(7)).join("; "), downstream_models: m.downstream.join("; "),
      upstream_count: m.upstream.length + m.upstreamSources.length, downstream_count: m.downstream.length, all_upstream_models: m.transitiveUpstream || 0, all_downstream_models: m.transitiveDownstream || 0,
      is_final: m.isFinal ? tr("yes") : tr("no"), depth: m.depth, description: m.description,
    }));
  }
  const MODEL_HEADERS = ["model", "table_name", "tags", "type", "layer", "materialization", "incremental_strategy", "unique_key", "path", "columns", "upstream_models", "upstream_sources", "downstream_models", "upstream_count", "downstream_count", "all_upstream_models", "all_downstream_models", "is_final", "depth", "description"];

  function sourceRows(result) {
    return result.sources.map((s) => ({ source: s.source, table: s.table, database: s.database, schema: s.schema, declared: s.declared ? tr("yes") : tr("no"), used_by: s.usedBy.join("; "), columns_used: s.usedColumns.join("; "), tags: (s.tags || []).join("; "), freshness_warn_after: s.freshness ? s.freshness.warnAfter : "", freshness_error_after: s.freshness ? s.freshness.errorAfter : "", loaded_at_field: s.loadedAtField || "", last_freshness_status: s.freshnessResult ? s.freshnessResult.status : "", last_loaded_at: s.freshnessResult ? s.freshnessResult.maxLoadedAt : "", description: s.description }));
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

  // a project with no source() reads seeds: say so rather than print an empty table and "0 / 0"
  const srcStat = (s) => (s.sourceTables || !s.seeds ? `${s.sourceTables} / ${s.sourceTablesUsed}` : tr("0 (the models read seeds)"));
  const colStat = (s) => s.columns + (s.columnsNotProduced ? " " + tr("(plus {n} declared in YAML but not produced by the SQL)", { n: s.columnsNotProduced }) : "");
  function noSourceText(result) {
    const seeds = result.models.filter((m) => m.kind === "seed").map((m) => m.name);
    return seeds.length ? tr("No source table is declared: the models read {n} seed(s) instead: {list}.", { n: seeds.length, list: seeds.join(", ") }) : tr("No source table is declared in this project.");
  }
  const list = (a, none) => a.join(", ") || tr(none);
  function toMarkdown(result) {
    const s = result.stats, L = [];
    const row = (cells) => "| " + cells.map((c) => tr(c)).join(" | ") + " |", rule = (n) => "|" + "---|".repeat(n);
    L.push("# " + tr("dbt documentation: {name}", { name: result.project.name }), "");
    L.push("## " + tr("Statistics"), "");
    L.push(row(["Metric", "Value"]), rule(2));
    [["Models", s.models], ["Snapshots", s.snapshots], ["Seeds", s.seeds], ["Source tables (declared / used)", srcStat(s)], ["Columns (models)", colStat(s)], ["Columns documented", `${s.columnsDocumented} / ${s.columns}`], ["Tests", s.tests], ["Final models", s.finalModels], ["Longest chain (models)", s.maxDepth], ["Dependencies (edges)", s.edges], ["Join relationships", s.relationships]]
      .forEach(([k, v]) => L.push(`| ${tr(k)} | ${v} |`));
    L.push("", tr("Models by layer:") + " " + Object.entries(s.byLayer).map(([k, v]) => `${k} ${v}`).join(", "), "", tr("Models by materialization:") + " " + Object.entries(s.byMaterialization).map(([k, v]) => `${k} ${v}`).join(", "), "");
    L.push("## " + tr("Sources used"), "");
    if (!result.sources.length) L.push(noSourceText(result));
    else L.push(row(["Source table", "Used by", "Columns used"]), rule(3));
    result.sources.forEach((x) => L.push(`| ${md(x.source + "." + x.table)}${x.declared ? "" : " " + tr("(not declared)")} | ${md(list(x.usedBy, "unused"))} | ${md(x.usedColumns.join(", "))} |`));
    L.push("", "## " + tr("Models"), "");
    result.models.forEach((m) => {
      const inc = m.incremental ? " (" + (m.incremental.effective || tr("default strategy")) + (m.incremental.isDefault ? ", " + tr("default") : "") + (m.uniqueKey ? ", unique_key: " + m.uniqueKey : "") + ")" : "";
      L.push(`### ${m.name}`, "", `- ${tr("Type")}: ${m.kind} | ${tr("Table")}: ${m.relationName || m.tableName || m.name}${m.aliased ? " (" + tr("alias") + ")" : ""} | ${tr("Layer")}: ${m.layer} | ${tr("Tags")}: ${(m.tags || []).join(", ") || "-"} | ${tr("Materialization")}: ${m.materialization}${inc} | ${tr("File")}: \`${m.path}\``);
      if (m.description) L.push(`- ${tr("Description")}: ${md(m.description)}`);
      L.push(`- ${tr("Built from")}: ${list([...m.upstream, ...m.upstreamSources.map((x) => x.slice(7))], "nothing (seed)")}`, `- ${tr("Used by")}: ${list(m.downstream, "none (final model)")}`, "");
      if (m.kind === "seed") { L.push(tr("Columns") + ": " + m.columns.map((c) => c.name).join(", "), ""); return; }
      L.push(row(["Column", "Type", "Transformation", "Expression", "Direct parents", "Source columns", "Description"]), rule(7));
      m.columns.forEach((c) => L.push(`| ${md(c.name)} | ${md(c.dataType)} | ${md(c.kind)} | \`${md((c.expr || "").slice(0, 120))}\` | ${md(c.deps.map(depLabel).join(", "))} | ${md(leavesOf(result, m.name, c.name).join(", "))} | ${md(c.description)} |`));
      L.push("");
    });
    L.push("## " + tr("How models are linked (joins and relationship tests)"), "", row(["Model", "Type", "Joined with", "Left", "Right"]), rule(5));
    result.relationships.forEach((r) => L.push(`| ${md(r.model)} | ${md(r.joinType)} | ${md(r.joinedTable)} | ${md(r.left.join(", "))} | ${md(r.right.join(", "))} |`));
    L.push("", "## " + tr("Column lineage: sources to final models"), "", row(["Final model", "Column", "Source column", "Path"]), rule(4));
    P.lineageRows(result, true).forEach((r) => L.push(`| ${md(r.model)} | ${md(r.column)} | ${md(r.sourceTable ? r.sourceTable + "." + r.sourceColumn : tr("(none)"))} | ${md(r.path)} |`));
    L.push("");
    return L.join("\n");
  }

  function toHtml(result) {
    const s = result.stats;
    const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(tr(h))}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const chips = (arr) => arr.map((x) => `<span class="chip">${esc(x)}</span>`).join(" ") || "-";
    const sections = [];
    sections.push(`<h2>${esc(tr("Statistics"))}</h2><div class="cards">${[["Models", s.models], ["Snapshots", s.snapshots], ["Seeds", s.seeds], ["Source tables used", s.sourceTables || !s.seeds ? `${s.sourceTablesUsed}/${s.sourceTables}` : tr("0 (seeds)")], ["Columns", s.columns], ["Tests", s.tests], ["Final models", s.finalModels], ["Longest chain", s.maxDepth]].map(([k, v]) => `<div class="card"><b>${esc(v)}</b><span>${esc(tr(k))}</span></div>`).join("")}</div>`);
    sections.push(`<h2>${esc(tr("Sources used"))}</h2>${!result.sources.length ? `<p>${esc(noSourceText(result))}</p>` : table(["Source table", "Used by", "Columns used"], result.sources.map((x) => [esc(`${x.source}.${x.table}`) + (x.declared ? "" : ` <i>${esc(tr("(not declared)"))}</i>`), chips(x.usedBy), chips(x.usedColumns)]))}`);
    sections.push(`<h2>${esc(tr("Models"))}</h2>` + result.models.map((m) => {
      const head = `<h3 id="m-${esc(m.name)}">${esc(m.name)} <small>${esc(m.kind)} · ${esc(m.layer)} · ${esc(m.materialization)}${m.incremental ? " (" + esc(m.incremental.effective || tr("default")) + ")" : ""}</small></h3><p class="meta">${esc(m.path)}</p>${m.description ? `<p>${esc(m.description)}</p>` : ""}<p><b>${esc(tr("Built from"))}:</b> ${chips([...m.upstream, ...m.upstreamSources.map((x) => x.slice(7))])}<br><b>${esc(tr("Used by"))}:</b> ${chips(m.downstream)}</p>`;
      if (m.kind === "seed") return head + `<p>${esc(tr("Columns"))}: ${chips(m.columns.map((c) => c.name))}</p>`;
      return head + table(["Column", "Type", "Transformation", "Expression", "Direct parents", "Source columns", "Description"], m.columns.map((c) => [`<b>${esc(c.name)}</b>`, esc(c.dataType), esc(c.kind), `<code>${esc((c.expr || "").slice(0, 160))}</code>`, chips(c.deps.map(depLabel)), chips(leavesOf(result, m.name, c.name)), esc(c.description)]));
    }).join(""));
    sections.push(`<h2>${esc(tr("How models are linked"))}</h2>${table(["Model", "Type", "Joined with", "Left", "Right"], result.relationships.map((r) => [esc(r.model), esc(r.joinType), esc(r.joinedTable), chips(r.left), chips(r.right)]))}`);
    sections.push(`<h2>${esc(tr("Column lineage: sources to final models"))}</h2>${table(["Final model", "Column", "Source column", "Path"], P.lineageRows(result, true).map((r) => [esc(r.model), esc(r.column), esc(r.sourceTable ? `${r.sourceTable}.${r.sourceColumn}` : tr("(none)")), `<code>${esc(r.path)}</code>`]))}`);
    const title = esc(tr("dbt documentation: {name}", { name: result.project.name }));
    return `<!doctype html><html lang="${I.lang()}"><head><meta charset="utf-8"><title>${title}</title><style>
body{font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;margin:32px auto;max-width:1200px;padding:0 20px;color:#17231e}h1{margin-bottom:0}h2{margin-top:40px;border-bottom:2px solid #c9ef74;padding-bottom:4px}h3 small{font-weight:400;color:#58665e;font-size:12px}
table{border-collapse:collapse;width:100%;margin:10px 0 24px;font-size:12.5px}th,td{border:1px solid #d7ddd4;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f3f5ef}code{font-size:11.5px;color:#444}
.chip{display:inline-block;background:#eef4e3;border-radius:10px;padding:0 8px;margin:1px 2px;font-size:11.5px}.cards{display:flex;flex-wrap:wrap;gap:10px}.card{border:1px solid #d7ddd4;border-radius:10px;padding:10px 16px;min-width:110px}.card b{display:block;font-size:22px}.card span{color:#58665e;font-size:12px}.meta{color:#58665e;margin-top:-8px}
</style></head><body><h1>${title}</h1><p class="meta">${esc(tr("Generated locally from the dbt project files."))}</p>${sections.join("")}</body></html>`;
  }

  /* Self-contained interactive page: same interface, project data embedded, no file picker. Needs js/assets.js (see tools/build-assets.js). */
  function toViewerHtml(result, opts) {
    const A = root.DbtDocAssets;
    if (!A) throw new Error(tr("Viewer assets are missing (run node tools/build-assets.js)."));
    const data = JSON.stringify(P.serialize(result, opts)).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
    const inline = (code) => String(code).replace(/<\/script/gi, "<\\/script");
    const lang = I.lang(); // the shared page opens in the language it was exported in, unless its reader already chose one
    return `<!doctype html>\n<html lang="${lang}" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<script>window.DbtDocLang=${JSON.stringify(lang)};try{var t=localStorage.getItem("dbtdoc-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");document.documentElement.dataset.theme=t}catch(e){}</script>\n<title>${esc(tr("dbt documentation: {name}", { name: result.project.name }))}</title>\n<style>${A.css}</style></head>\n<body>${A.body}\n<script id="dbt-data" type="application/json">${data}</script>\n` +
      ["i18n", "project", "diff", "search", "sqlhl", "exporters", "graph", "testgen"].map((k) => `<script>${inline(A.scripts[k])}</script>`).join("\n") +
      `\n<script>window.DbtDocData = JSON.parse(document.getElementById("dbt-data").textContent);</script>\n<script>${inline(A.scripts.app)}</script></body></html>`;
  }

  const api = { toViewerHtml, toMarkdown, toHtml, toJson, toCsv, zip, workbook, columnRows, COLUMN_HEADERS, LINEAGE_HEADERS, modelRows, MODEL_HEADERS, sourceRows, SOURCE_HEADERS, relationshipRows, REL_HEADERS, esc, depLabel, relLabel };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.exporters = api;
})(typeof window !== "undefined" ? window : globalThis);
