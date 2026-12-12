// Optional: serve this folder locally (node tools/serve.js) then open http://localhost:4000
const http = require("http"), fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); if (p === "/") p = "/index.html";
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end("Not found"); }
  res.setHeader("Content-Type", (types[path.extname(f)] || "application/octet-stream") + "; charset=utf-8");
  fs.createReadStream(f).pipe(res);
}).listen(process.env.PORT || 4000, () => console.log("http://localhost:" + (process.env.PORT || 4000)));
