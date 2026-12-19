/* Recent projects, kept in this browser only (IndexedDB). Nothing leaves the computer.
   save(result) / list() / get(id) / remove(id) / clear(); the analysed project is stored as the same JSON the shared HTML page embeds. */
(function (root) {
  "use strict";
  const DB = "dbtdoc-recent", STORE = "projects", MAX = 8, FLAG = "dbtdoc-remember";
  const idb = () => { try { return root.indexedDB || null; } catch (e) { return null; } };
  const store = () => { try { return root.localStorage || null; } catch (e) { return null; } };

  // off until the person turns it on: the saved copy holds the SQL code, which may be a client's
  const enabled = () => { const s = store(); try { return !!s && s.getItem(FLAG) === "on"; } catch (e) { return false; } };
  const setEnabled = (on) => { const s = store(); try { if (s) s.setItem(FLAG, on ? "on" : "off"); } catch (e) { /* storage blocked */ } };
  const available = () => !!idb();

  function open() {
    return new Promise((resolve, reject) => {
      const f = idb(); if (!f) return reject(new Error("IndexedDB is not available"));
      const rq = f.open(DB, 1);
      rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE, { keyPath: "id" }); };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error || new Error("IndexedDB error"));
    });
  }
  const run = (mode, fn) => open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode), st = tx.objectStore(STORE);
    let out;
    Promise.resolve(fn(st)).then((v) => { out = v; }, reject);
    tx.oncomplete = () => { db.close(); resolve(out); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error("IndexedDB error")); };
  }));
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

  // one entry per project AND place it was opened from: two projects with the same dbt name (two clients, two branches) must not replace each other
  const keyOf = (name, from) => (from ? name + " \u2014 " + from : name);

  /* the entries without their (large) data, newest first */
  async function list() {
    if (!available()) return [];
    const all = await run("readonly", (st) => req(st.getAll()));
    return all.map(({ data, ...meta }) => meta).sort((a, b) => b.savedAt - a.savedAt);
  }
  async function get(id) {
    const e = await run("readonly", (st) => req(st.get(id)));
    return e ? { meta: (({ data, ...m }) => m)(e), data: JSON.parse(e.data) } : null;
  }
  async function save(result, serialize, from) {
    if (!available() || !enabled()) return false;
    const name = result.project && result.project.name; if (!name) return false;
    const s = result.stats || {};
    const entry = { id: keyOf(name, from), name, savedAt: Date.now(), from: from || "", dbtVersion: (result.project && result.project.dbtVersion) || "",
      stats: { models: s.models || 0, sourceTables: s.sourceTables || 0, columns: s.columns || 0 }, data: JSON.stringify(serialize(result, { includeSql: true })) };
    await run("readwrite", async (st) => {
      st.put(entry);
      const all = await req(st.getAll()); // keep the latest MAX projects
      all.sort((a, b) => b.savedAt - a.savedAt).slice(MAX).forEach((x) => st.delete(x.id));
    });
    return true;
  }
  const remove = (id) => run("readwrite", (st) => { st.delete(id); });
  const clear = () => run("readwrite", (st) => { st.clear(); });

  const api = { save, list, get, remove, clear, enabled, setEnabled, available, keyOf, MAX };
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.recent = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
