/* Small layered DAG renderer (SVG, no dependency). Left = sources, right = final models. */
(function (root) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const el = (name, attrs, text) => { const e = document.createElementNS(NS, name); Object.keys(attrs || {}).forEach((k) => e.setAttribute(k, attrs[k])); if (text != null) e.textContent = text; return e; };

  /**
   * nodes: [{id, label, sub?, layer, cls?, title?}]   edges: [{from, to, ambiguous?}]
   * opts: {onSelect(id), selected, width, height, gapX, gapY}
   */
  function render(container, nodes, edges, opts) {
    opts = opts || {};
    container.textContent = "";
    if (!nodes.length) { container.textContent = root.DbtDoc && root.DbtDoc.i18n ? root.DbtDoc.i18n.t("Nothing to display.") : "Nothing to display."; return; }
    const W = opts.width || 200, H = opts.height || 46, GX = opts.gapX || 70, GY = opts.gapY || 14;
    const byLayer = new Map();
    nodes.forEach((n) => { if (!byLayer.has(n.layer)) byLayer.set(n.layer, []); byLayer.get(n.layer).push(n); });
    const layers = [...byLayer.keys()].sort((a, b) => a - b);
    const parents = new Map(), children = new Map();
    nodes.forEach((n) => { parents.set(n.id, []); children.set(n.id, []); });
    edges.forEach((e) => { if (parents.has(e.to) && children.has(e.from)) { parents.get(e.to).push(e.from); children.get(e.from).push(e.to); } });

    const pos = new Map();
    layers.forEach((l) => byLayer.get(l).sort((a, b) => a.label.localeCompare(b.label)).forEach((n, i) => pos.set(n.id, i)));
    const bary = (n, nb) => { const arr = nb.get(n.id).map((x) => pos.get(x)).filter((x) => x != null); return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : pos.get(n.id); };
    for (let sweep = 0; sweep < 4; sweep++) {
      const seq = sweep % 2 === 0 ? layers : layers.slice().reverse();
      seq.forEach((l) => { byLayer.get(l).map((n) => [n, bary(n, sweep % 2 === 0 ? parents : children)]).sort((a, b) => a[1] - b[1]).forEach(([n], i) => pos.set(n.id, i)); });
    }
    const maxCount = Math.max(...layers.map((l) => byLayer.get(l).length));
    const xy = new Map();
    // short layers are centred on the tallest one only while the graph is about a screen high; on a big project
    // they start at the top, so the view does not open on an empty area
    const centre = maxCount * (H + GY) <= 1200;
    layers.forEach((l, li) => {
      const list = byLayer.get(l).slice().sort((a, b) => pos.get(a.id) - pos.get(b.id));
      const off = centre ? ((maxCount - list.length) * (H + GY)) / 2 : 0;
      list.forEach((n, i) => xy.set(n.id, { x: 20 + li * (W + GX), y: 20 + off + i * (H + GY) }));
    });
    const totalW = 40 + layers.length * (W + GX) - GX, totalH = 40 + maxCount * (H + GY) - GY;

    const svg = el("svg", { width: totalW, height: totalH, viewBox: `0 0 ${totalW} ${totalH}`, class: "dag" });
    const defs = el("defs");
    const marker = el("marker", { id: "arr", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" });
    marker.appendChild(el("path", { d: "M0,0 L10,5 L0,10 z", fill: "currentColor" }));
    defs.appendChild(marker); svg.appendChild(defs);

    const edgeEls = [];
    edges.forEach((e) => {
      const a = xy.get(e.from), b = xy.get(e.to);
      if (!a || !b) return;
      const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
      const p = el("path", { d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, class: "edge" + (e.ambiguous ? " ambiguous" : ""), "marker-end": "url(#arr)" });
      svg.appendChild(p); edgeEls.push({ p, e });
    });
    const nodeEls = new Map();
    nodes.forEach((n) => {
      const q = xy.get(n.id);
      const g = el("g", { class: `node ${n.cls || ""}`, transform: `translate(${q.x},${q.y})`, tabindex: "0" });
      g.appendChild(el("title", {}, n.title || (n.sub ? `${n.label}.${n.sub}` : n.label)));
      g.appendChild(el("rect", { width: W, height: H, rx: 8 }));
      g.appendChild(el("rect", { class: "bar", x: 0, y: 5, width: 4, height: H - 10, rx: 2 })); // the stage colour (source, staging, ...) is set by the node class
      const clip = (s, n2) => (s.length > n2 ? s.slice(0, n2 - 1) + "…" : s);
      if (n.sub) { g.appendChild(el("text", { x: 12, y: 19, class: "t1" }, clip(n.label, 28))); g.appendChild(el("text", { x: 12, y: 36, class: "t2" }, clip(n.sub, 30))); }
      else g.appendChild(el("text", { x: 12, y: H / 2 + 5, class: "t1" }, clip(n.label, 29)));
      g.addEventListener("click", () => { select(n.id); if (opts.onSelect) opts.onSelect(n.id); });
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { select(n.id); if (opts.onSelect) opts.onSelect(n.id); } });
      svg.appendChild(g); nodeEls.set(n.id, g);
    });

    function related(id, dir) { const seen = new Set([id]); const st = [id]; while (st.length) { const x = st.pop(); (dir === "up" ? parents : children).get(x).forEach((y) => { if (!seen.has(y)) { seen.add(y); st.push(y); } }); } return seen; }
    function select(id) {
      const up = related(id, "up"), down = related(id, "down");
      nodeEls.forEach((g, nid) => { g.classList.toggle("sel", nid === id); g.classList.toggle("dim", !(up.has(nid) || down.has(nid))); });
      edgeEls.forEach(({ p, e }) => { const hit = (up.has(e.from) && up.has(e.to)) || (down.has(e.from) && down.has(e.to)); p.classList.toggle("dim", !hit); p.classList.toggle("hit", hit); });
    }
    function clear() { nodeEls.forEach((g) => g.classList.remove("sel", "dim")); edgeEls.forEach(({ p }) => p.classList.remove("dim", "hit")); }
    container.appendChild(svg);
    if (opts.selected && nodeEls.has(opts.selected)) select(opts.selected);
    // open the view on the selected node, or else on the first node of the left-most layer
    const sel = xy.get(opts.selected), focus = sel || xy.get(byLayer.get(layers[0]).slice().sort((a, b) => pos.get(a.id) - pos.get(b.id))[0].id);
    if (focus && container.clientHeight) { container.scrollTop = Math.max(0, focus.y - (sel ? container.clientHeight / 3 : 20)); container.scrollLeft = Math.max(0, focus.x - 40); }
    svg.addEventListener("dblclick", clear);
    return { select, clear };
  }

  const api = { render };
  root.DbtDoc = root.DbtDoc || {};
  root.DbtDoc.graph = api;
})(typeof window !== "undefined" ? window : globalThis);
