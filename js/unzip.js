/* Minimal .zip reader (no dependency): lists the entries of a zip file and inflates them on demand.
   Browser: uses the built-in DecompressionStream. Node 18+: same API.
   unzip(arrayBuffer) -> [{ path, file: { size, text(), slice(0, n).text() } }]  (same shape as the entries read from a folder) */
(function (root) {
  "use strict";

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("this browser cannot open .zip files (DecompressionStream missing). Unzip the project and select the folder instead.");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function unzip(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // end of central directory record: signature 0x06054b50, searched from the end (a comment may follow it)
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("this file is not a valid .zip archive");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || p === 0xffffffff) throw new Error("zip64 archives are not supported. Unzip the project and select the folder instead.");
    const utf8 = new TextDecoder("utf-8");
    const out = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("the .zip archive is damaged");
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, "/");
      p += 46 + nlen + elen + clen;
      if (name.endsWith("/") || /(^|\/)(__MACOSX\/|\._)/.test(name)) continue; // folders and macOS metadata
      if (flags & 1) throw new Error("the .zip archive is password protected");
      const entry = { path: name.replace(/^\.?\//, ""), file: null };
      let cache = null;
      const read = async () => {
        if (cache) return cache;
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const raw = bytes.subarray(start, start + csize);
        if (method === 0) cache = raw;
        else if (method === 8) cache = await inflateRaw(raw);
        else throw new Error("unsupported compression method in " + name);
        return cache;
      };
      entry.file = {
        size: usize,
        text: async () => utf8.decode(await read()),
        slice(a, b) { return { text: async () => utf8.decode((await read()).subarray(a || 0, b)) }; },
      };
      out.push(entry);
    }
    return out;
  }

  /* entries from a folder or file picker: any .zip at the top level is replaced by the files it contains */
  async function expandZips(entries) {
    const res = [];
    for (const e of entries) {
      if (!/^[^/]+\.zip$/i.test(e.path)) { res.push(e); continue; }
      const inner = unzip(await (e.file.arrayBuffer ? e.file.arrayBuffer() : e.file));
      for (const x of inner) res.push(x);
    }
    return res;
  }

  const api = { unzip, expandZips };
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.unzip = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
