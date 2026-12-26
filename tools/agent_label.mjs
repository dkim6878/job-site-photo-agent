// The page where Minseo labels the photo agent's test photos: _agent-test/queue.json, a list of { id, path }, until there are 100
// finished and 100 in progress. Every answer is written to labels.json at once, so closing the page loses nothing. Only
// this computer can open it, and it serves only the photos in that list.
// Usage: node tools/agent_label.mjs, then open http://127.0.0.1:4391
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const STATES = ["finished", "progress", "unsure", "render"];

/** The labelled photos by what they test. */
export function groups(labels) {
  const out = { finished: [], progress: [], render: [] };
  for (const [id, label] of Object.entries(labels)) {
    if (label.state !== "unsure") out[label.state].push(id);
  }
  return out;
}

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Label test photos</title>
<style>
  * { box-sizing: border-box } body { margin: 0; height: 100vh; display: grid; grid-template-columns: 1fr 340px; font: 15px/1.5 system-ui; color: #222; background: #f4f3f0 }
  figure { margin: 0; min-width: 0; height: 100vh; display: grid; place-items: center; background: #1d1d1b }
  img { max-width: 100%; max-height: 100vh; object-fit: contain }
  aside { padding: 20px; overflow: auto } h2 { font-size: 15px; margin: 18px 0 6px } p { margin: 0 0 8px }
  button { display: block; width: 100%; margin: 0 0 6px; padding: 8px 12px; border: 1px solid #bbb; border-radius: 6px; background: #fff; font: inherit; text-align: left; cursor: pointer }
  button[aria-pressed=true] { background: #1f4d3a; border-color: #1f4d3a; color: #fff } button:focus-visible { outline: 3px solid #e0a030 }
  kbd { float: right; opacity: .6; font: inherit } .row { display: flex; gap: 6px } #error { color: #b00020; font-weight: 600 }
  table { width: 100%; border-collapse: collapse } td:last-child { text-align: right; font-variant-numeric: tabular-nums }
</style>
<figure><img id="photo" alt="The photo to label"></figure>
<aside>
  <table><tr><td>Finished<td id="n-finished"><tr><td>In progress<td id="n-progress"><tr><td>3D renders<td id="n-render"></table>
  <h2>Is what it shows finished?</h2>
  <button data-state="finished">Finished <kbd>1</kbd></button>
  <button data-state="progress">In progress <kbd>2</kbd></button>
  <button data-state="unsure">Can't tell <kbd>3</kbd></button>
  <button data-state="render">3D render, not a photo <kbd>4</kbd></button>
  <p><b>Finished</b> means nothing is left to do in what the photo shows. Inside: final floor, walls, fittings and lights in place, no protective film, tools, loose materials or bare surfaces. Outside: finished walls and roof, no scaffolding. Anything less is in progress. Any doubt is "can't tell".</p>
  <h2 id="where"></h2>
  <div class="row"><button id="back">Back <kbd>⌫</kbd></button><button id="save">Save, next <kbd>⏎</kbd></button></div>
  <p id="error" role="alert"></p>
</aside>
<script>
  const $ = id => document.getElementById(id), all = q => [...document.querySelectorAll(q)];
  let items, labels, counts, at = 0, state = null;
  const full = () => counts.finished >= 100 && counts.progress >= 100;
  const next = from => full() ? -1 : items.findIndex((x, i) => i >= from && !labels[x.id]);
  function draw() {
    for (const k in counts) $("n-" + k).textContent = counts[k] + (k === "render" ? "" : " / 100");
    all("[data-state]").forEach(b => b.setAttribute("aria-pressed", b.dataset.state === state));
  }
  function show(i) {
    at = i; $("error").textContent = "";
    const x = items[i], old = x && labels[x.id];
    state = old?.state ?? null; draw();
    $("photo").hidden = !x;
    if (x) $("photo").src = "/photo?id=" + encodeURIComponent(x.id);
    $("where").textContent = x ? "Photo " + (i + 1) + " of " + items.length : full() ? "Done. Both counters are full." : "No photos left, and a counter is still under 100. Tell Claude: it can pick more.";
  }
  async function save() {
    const x = items[at]; if (!x) return;
    if (!state) return $("error").textContent = "Choose an answer first.";
    const label = { state };
    const res = await fetch("/label", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x.id, label }) }).catch(() => null);
    if (!res?.ok) return $("error").textContent = "Not saved. Is the program still running?";
    labels[x.id] = label; counts = await res.json();
    const n = next(at + 1); show(n < 0 ? (next(0) < 0 ? items.length : next(0)) : n);
  }
  const back = () => at > 0 && show(at - 1);
  all("[data-state]").forEach(b => b.onclick = () => { state = b.dataset.state; draw(); });
  $("save").onclick = save; $("back").onclick = back;
  $("photo").onerror = () => { $("error").textContent = "This photo can't be shown. Mark it can't tell."; };
  addEventListener("keydown", e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const k = e.key.toLowerCase(), s = { 1: "finished", 2: "progress", 3: "unsure", 4: "render" }[k];
    if (s) { state = s; draw(); } else if (k === "enter") save(); else if (k === "backspace") back(); else return;
    e.preventDefault();
  });
  fetch("/list").then(r => r.json()).then(d => { ({ items, labels, counts } = d); const n = next(0); show(n < 0 ? items.length : n); });
</script></html>`;

function serve(port) {
  const root = path.resolve(import.meta.dirname, "..");
  const dir = path.join(root, "_agent-test");
  const labelsFile = path.join(dir, "labels.json");
  const labels = existsSync(labelsFile) ? JSON.parse(readFileSync(labelsFile, "utf8")) : {};
  const list = new Map(JSON.parse(readFileSync(path.join(dir, "queue.json"), "utf8")).map(x => [x.id, path.join(root, x.path)]));
  const converted = mkdtempSync(path.join(tmpdir(), "agent-label-"));
  const counts = () => Object.fromEntries(Object.entries(groups(labels)).map(([k, ids]) => [k, ids.length]));

  http.createServer(async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/") return send(200, "text/html; charset=utf-8", PAGE);
      if (url.pathname === "/list") return send(200, "application/json", JSON.stringify({ items: [...list.keys()].map(id => ({ id })), labels, counts: counts() }));
      if (url.pathname === "/photo") {
        const id = url.searchParams.get("id");
        let file = list.get(id);
        if (!file) return send(404, "text/plain", "not in the list");
        if (/\.heic$/i.test(file)) {   // browsers can't show iPhone photos; sips comes with macOS
          const jpg = path.join(converted, `${encodeURIComponent(id)}.jpg`);   // not the file's name: IMG_0001.HEIC can be in two folders
          if (!existsSync(jpg)) execFileSync("sips", ["-s", "format", "jpeg", file, "--out", jpg], { stdio: "ignore" });
          file = jpg;
        }
        const ext = path.extname(file).slice(1).toLowerCase();
        return send(200, `image/${ext === "jpg" ? "jpeg" : ext}`, readFileSync(file));
      }
      if (url.pathname === "/label" && req.method === "POST" && req.headers["content-type"] === "application/json") {
        let body = "";
        for await (const part of req) body += part;
        const { id, label } = JSON.parse(body);
        if (!list.has(id) || !STATES.includes(label?.state)) return send(400, "text/plain", "bad label");
        labels[id] = { state: label.state };
        writeFileSync(`${labelsFile}.new`, JSON.stringify(labels, null, 1));
        renameSync(`${labelsFile}.new`, labelsFile);   // in one step, so a crash can't leave half a file
        return send(200, "application/json", JSON.stringify(counts()));
      }
      send(404, "text/plain", "not found");
    } catch (error) {
      console.error(error.message);
      if (!res.headersSent) send(500, "text/plain", "failed");
    }
  }).listen(port, "127.0.0.1", () => console.log(`label the photos at http://127.0.0.1:${port}`));
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) serve(4391);
