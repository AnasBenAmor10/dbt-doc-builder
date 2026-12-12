// Excel workbook and CSV helpers. Run: node tests/csv.js
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
["yaml", "sql", "lineage", "manifest", "project", "diff", "exporters"].forEach((m) => require(`../js/${m}.js`));
const { project: P, exporters: X } = globalThis.DbtDoc;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const list = [];
(function w(d) { fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const f = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "logs") w(f); } else list.push({ path: path.relative(path.join(__dirname, ".."), f).replace(/\\/g, "/"), text: fs.readFileSync(f, "utf8") }); }); })(path.join(__dirname, "..", "sample_project"));
const r = P.analyze(list);
const all = () => P.lineageRows(r, false);

ok(X.toCsv(["a", "b"], [{ a: "x;y", b: 'q"r' }], { sep: ";" }) === 'a;b\r\n"x;y";"q""r"', "cells containing the separator or quotes are quoted");
ok(X.toCsv(["a"], [{ a: "x,y" }], { sep: ";" }).endsWith("x,y") && X.toCsv(["a"], [{ a: "x,y" }]).endsWith('"x,y"'), "comma is quoted only when it is the separator");
ok(X.toCsv(["sourceTable", "tablePath"], []) === "source_table,table_path", "snake_case header names in the remaining CSV downloads");

// Excel workbook
const xf = path.join(os.tmpdir(), "wb_test.xlsx"); fs.writeFileSync(xf, X.workbook(r, all));
let xo = "";
try { xo = cp.execFileSync("python", ["-I", "-X", "utf8", "-c", "import openpyxl,sys;wb=openpyxl.load_workbook(sys.argv[1]);print('|'.join(wb.sheetnames));m=wb['Models'];print(m.freeze_panes,m.auto_filter.ref);print(m['A3'].value,m['A3'].fill.fgColor.rgb);print(sorted({c.fill.fgColor.rgb for c in m['B'][3:]}));print(wb['Summary']['A15'].hyperlink.location)", xf]).toString(); } catch (e) { xo = "ERR " + (e.stderr || e.message); }
ok(/^Summary\|Models\|Columns\|Sources\|Relationships\|Lineage \(final models\)\|Lineage \(all models\)/.test(xo), "xlsx opens (openpyxl) with the 7 sheets: " + xo.split("\n")[0]);
ok(/A4 A3:T\d+/.test(xo) && /FF1E3A8A/.test(xo), "frozen header, filter and coloured header");
ok(/'?Models'?!A1/.test(xo), "summary has clickable links to the sheets");
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
