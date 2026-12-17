// French / English switch: every English text has a French translation, exports follow the chosen language,
// English stays the default and its output is unchanged. Run: node tests/i18n.js
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
["i18n", "yaml", "sql", "lineage", "manifest", "project", "diff", "exporters"].forEach((m) => require(`../js/${m}.js`));
const { i18n: I, project: P, exporters: X, diff: D } = globalThis.DbtDoc;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const norm = (s) => String(s).replace(/\s+/g, " ").trim();
const hasFr = (k) => I.FR[k] !== undefined || I.FR[norm(k)] !== undefined;

// 1. English is the default language
ok(I.lang() === "en", "default language is English");
ok(I.t("Overview") === "Overview", "English texts come back unchanged");

// 2. every text sent to the translator in the code exists in French
function argsAt(src, start) { // source slices of the arguments of the call whose "(" is at start
  const args = []; let depth = 0, cur = start + 1, q = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { depth--; if (!depth) { args.push(src.slice(cur, i)); return args; } }
    else if (c === "," && depth === 1) { args.push(src.slice(cur, i)); cur = i + 1; }
  }
  return args;
}
const literals = (s) => [...s.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`$]*)`/g)].map((m) => (m[1] != null ? JSON.parse('"' + m[1] + '"') : m[2] != null ? m[2] : m[3]));
const used = new Set();
for (const f of ["js/app.js", "js/exporters.js", "js/diff.js", "js/graph.js"]) {
  const src = read(f);
  for (const m of src.matchAll(/(?<![\w.$])(T|tr|Tn|i18n\.t)\(/g)) {
    const a = argsAt(src, m.index + m[0].length - 1);
    (m[1] === "Tn" ? [a[1], a[2]] : [a[0]]).filter(Boolean).forEach((x) => literals(x).forEach((k) => used.add(k)));
  }
}
// label tables of app.js whose values go through T() when shown
const app = read("js/app.js");
for (const name of ["TABS", "TAB_GROUPS", "KIND_LABEL", "KIND_VERB", "STRATEGY_TEXT", "TYPE_LABEL"]) {
  const at = app.search(new RegExp(`const ${name} = [\\[{]`));
  if (at < 0) continue;
  const open = app.indexOf(name === "TABS" || name === "TAB_GROUPS" ? "[" : "{", at);
  const body = argsAt(app.replace(/^/, ""), open).join(",");
  literals(body).filter((s) => /[A-Z ]/.test(s)).forEach((k) => used.add(k));
}
Object.values(globalThis.DbtDoc.search ? globalThis.DbtDoc.search.LABELS || {} : {}).forEach((k) => used.add(k));
const ignore = new Set(["", "{n} ", "s"]); // pieces glued around plural words
const missCode = [...used].filter((k) => !ignore.has(k) && !hasFr(k));
ok(used.size > 300 && !missCode.length, `${used.size} texts of the code have a French translation` + (missCode.length ? ": missing " + JSON.stringify(missCode.slice(0, 10)) : ""));

// 3. every static text of the page (data-i18n) has a French translation
const html = read("index.html"), missHtml = [];
for (const m of html.matchAll(/<(\w+)\b([^>]*\bdata-i18n(?:-attr)?\b[^>]*)>/g)) {
  const attrs = m[2], tag = m[1];
  const att = /data-i18n-attr="([^"]*)"/.exec(attrs);
  if (att) att[1].split(/\s+/).filter(Boolean).forEach((a) => { const v = new RegExp(`\\b${a}="([^"]*)"`).exec(attrs); if (v && !hasFr(v[1])) missHtml.push(v[1]); });
  if (/\bdata-i18n(?:\s|=|$)/.test(attrs)) {
    const rest = html.slice(m.index + m[0].length), end = rest.indexOf(`</${tag}>`);
    const inner = norm(rest.slice(0, end));
    if (!hasFr(inner)) missHtml.push(inner);
  }
}
ok(!missHtml.length, "texts and attributes of index.html have a French translation" + (missHtml.length ? ": missing " + JSON.stringify(missHtml) : ""));
ok(/data-lang="en"[^>]*aria-pressed="true"/.test(html) && /data-lang="fr"/.test(html), "the page has the EN / FR switch, English selected");

// 4. no French text is empty, and placeholders match
const badVars = Object.entries(I.FR).filter(([en, fr]) => !fr || String((en.match(/\{\w+\}/g) || []).sort()) !== String((fr.match(/\{\w+\}/g) || []).sort()));
ok(!badVars.length, "French texts are not empty and keep the same {placeholders}" + (badVars.length ? ": " + JSON.stringify(badVars.slice(0, 5)) : ""));

// 5. analyser warnings are translated
const list = [];
(function w(d) { fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const f = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "logs") w(f); } else list.push({ path: path.relative(ROOT, f).replace(/\\/g, "/"), text: fs.readFileSync(f, "utf8") }); }); })(path.join(ROOT, "sample_project"));
const r = P.analyze(list), all = () => P.lineageRows(r, false);
ok(I.tw('Model "x" has no SQL file') !== undefined, "warning translator runs");
const enMd = X.toMarkdown(r), enCsv = X.toCsv(["sourceTable", "tablePath"], []);

// 6. exports in French
I.setLang("fr");
ok(I.lang() === "fr" && I.t("Overview") !== "Overview", "switching to French translates the texts");
const md = X.toMarkdown(r);
ok(md !== enMd && /Statistiques|Modèles/.test(md) && !/\bNone\b|## Models\b/.test(md), "Markdown documentation comes out in French");
ok(X.toCsv(["sourceTable", "tablePath"], []) === "table_source,chemin_tables", "CSV column names are in French (snake_case, no accents)");
const rep = X.toHtml(r);
ok(/<html lang="fr"/.test(rep) && /Modèles/.test(rep), "HTML report comes out in French");
const wb = X.workbook(r, all);
ok(wb && wb.length > 1000, "Excel workbook builds in French");
const warns = (r.warnings || []).map((w) => I.tw(typeof w === "string" ? w : w.message || ""));
ok(!r.warnings || !r.warnings.length || warns.some((w, i) => w !== (typeof r.warnings[i] === "string" ? r.warnings[i] : r.warnings[i].message)), "sample warnings are translated");
const r2 = P.analyze(list.filter((f, i) => i !== list.findIndex((g) => /models\/.*\.sql$/.test(g.path))));
const enDiff = (I.setLang("en"), D.toMarkdown(D.compare(r2, r)));
I.setLang("fr");
const dmd = D.toMarkdown(D.compare(r2, r));
ok(dmd !== enDiff && dmd.length > 50, "comparison report comes out in French");
ok(!I.missing.size, "no English text was missing a French translation during the exports" + (I.missing.size ? ": " + JSON.stringify([...I.missing].slice(0, 10)) : ""));

// 7. back to English: same output as before
I.setLang("en");
ok(X.toMarkdown(r) === enMd && X.toCsv(["sourceTable", "tablePath"], []) === enCsv, "back in English, exports are identical to the original ones");
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
