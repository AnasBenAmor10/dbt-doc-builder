// SQL colouring. Run: node tests/sqlhl.js
const H = require("../js/sqlhl.js").highlight;
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log("FAIL:", m); } else console.log("ok  :", m); };
const strip = (h) => h.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const sql = "-- total\nselect a.id, count(*) as n, 'it''s' as s, 12.5 as x, \"My Col\" from {{ ref('m') }} a /* c1 */ where a.x < 3 and b > 2\n{% if is_incremental() %} group by 1 {% endif %}";
const h = H(sql);
ok(strip(h) === sql, "the text is unchanged once the tags are removed");
ok(/<span class="sq-c">-- total<\/span>/.test(h) && /<span class="sq-c">\/\* c1 \*\/<\/span>/.test(h), "comments");
ok(/<span class="sq-k">select<\/span>/.test(h) && /<span class="sq-k">where<\/span>/.test(h) && /<span class="sq-k">group<\/span>/.test(h), "keywords");
ok(/<span class="sq-f">count<\/span>/.test(h) && /<span class="sq-f">ref<\/span>|sq-j">\{\{ ref/.test(h), "functions");
ok(/<span class="sq-s">'it''s'<\/span>/.test(h), "string with an escaped quote");
ok(/<span class="sq-n">12.5<\/span>/.test(h), "number");
ok(/<span class="sq-i">"My Col"<\/span>/.test(h), "quoted identifier");
ok(/<span class="sq-j">\{\{ ref\('m'\) \}\}<\/span>/.test(h) && /<span class="sq-j">\{% if is_incremental\(\) %\}<\/span>/.test(h), "Jinja blocks are one piece");
ok(!/sq-k">select<\/span>.*-- total/.test(H("-- select from where")), "keywords inside a comment are not coloured");
ok(H("a < b & c").includes("&lt;") && H("<script>").includes("&lt;script&gt;"), "HTML is escaped");
ok(!/<span class="sq-k">id<\/span>/.test(H("select a.id from t")), "an ordinary word is not a keyword");
console.log(fail ? "FAILED" : "ALL PASSED"); process.exit(fail ? 1 : 0);
