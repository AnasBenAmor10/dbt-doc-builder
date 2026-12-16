// .zip reading. Run: node tests/unzip.js <any.zip made with deflate> (the test builds its own with python when no argument)
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");
["yaml", "sql", "lineage", "manifest", "project"].forEach((m) => require(`../js/${m}.js`));
const U = require("../js/unzip.js"), P = globalThis.DbtDoc.project;
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbtzip-"));
  const zip = path.join(dir, "proj.zip");
  const src = path.join(__dirname, "..", "sample_project");
  cp.execFileSync("python", ["-I", "-c", `import zipfile,os,sys
src,out=sys.argv[1],sys.argv[2]
z=zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED)
for r,_,fs in os.walk(src):
    for f in fs:
        p=os.path.join(r,f); z.write(p,'my_proj/'+os.path.relpath(p,src).replace(os.sep,'/'))
z.writestr('my_proj/dbt_packages/x/models/bad.sql','select 1')
z.writestr('__MACOSX/._junk','x'); z.close()`, src, zip]);
  const entries = U.unzip(fs.readFileSync(zip));
  ok(entries.length > 3 && entries.every((e) => e.path.startsWith("my_proj/") || e.path.startsWith("__")), "entries listed: " + entries.length);
  ok(!entries.some((e) => /__MACOSX|\._/.test(e.path)), "macOS junk skipped");
  const direct = [];
  (function walk(d, pre) { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p, pre + n + "/") : direct.push([pre + n, fs.readFileSync(p, "utf8")]); } })(src, "my_proj/");
  let same = 0;
  for (const [p, t] of direct) { const e = entries.find((x) => x.path === p); if (e && (await e.file.text()) === t && e.file.size === Buffer.byteLength(t)) same++; }
  ok(same === direct.length, `all ${direct.length} files inflate identically`);
  const e0 = entries.find((x) => /\.sql$/.test(x.path));
  ok((await e0.file.slice(0, 5).text()) === (await e0.file.text()).slice(0, 5), "slice().text()");
  const files = [];
  for (const e of entries.filter((x) => /\.(sql|ya?ml)$/.test(x.path) && !/dbt_packages/.test(x.path))) files.push({ path: e.path, text: await e.file.text() });
  const res = P.analyze(files);
  ok(res.models.length > 0, "project analyzed from zip: " + res.models.length + " models");
  const ex = await U.expandZips([{ path: "proj.zip", file: new Blob([fs.readFileSync(zip)]) }, { path: "a/b.zip", file: null }]);
  ok(ex.length === entries.length + 1, "expandZips only expands top-level archives");
  let err = null; try { U.unzip(Buffer.from("not a zip at all, definitely not one ........")); } catch (e) { err = e; }
  ok(err && /valid \.zip/.test(err.message), "invalid file -> clear error");
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fail ? "FAILED" : "ALL PASSED"); process.exit(fail ? 1 : 0);
})();
