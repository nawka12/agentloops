// The studio's windows: docked as tabs, dragged out to float, dragged to an edge to dock, and remembered. Runs the real UI in headless Chromium over its debugging port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { studio } from "../src/studio.ts";
import { which } from "../src/export.ts";

const chromium = which("chromium", "chromium-browser", "google-chrome", "google-chrome-stable");

test("studio windows dock, tab, float and come back after a reload", { skip: chromium ? false : "chromium is not installed", timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "alp-windows-test-")), file = join(dir, "song.alp.json");
  copyFileSync(fileURLToPath(new URL("../examples/demo.alp.json", import.meta.url)), file);
  const s = await studio({ file, port: 0 });
  const c = spawn(chromium!, ["--headless=new", "--disable-gpu", "--mute-audio", "--no-first-run", "--disable-dev-shm-usage", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "chrome")}`, "--window-size=1400,900", s.url], { stdio: ["ignore", "ignore", "pipe"] });
  const gone = new Promise((r) => c.on("exit", r));
  let ws: WebSocket | undefined;
  try {
    const port = await new Promise<string>((ok) => { let b = ""; c.stderr.on("data", (d) => { const m = /ws:\/\/[^:]+:(\d+)/.exec(b += d); if (m) ok(m[1]); }); });
    const tab = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]).find((t) => t.type === "page");
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => (ws!.onopen = r));
    let n = 0;
    const page = (fn: Function, ...a: any[]) => new Promise<any>((ok, bad) => {
      const id = ++n, on = (m: MessageEvent) => { const d = JSON.parse(m.data); if (d.id !== id) return; ws!.removeEventListener("message", on); const r = d.result; !r || r.exceptionDetails ? bad(new Error(JSON.stringify(r?.exceptionDetails ?? d.error))) : ok(r.result.value); };
      ws!.addEventListener("message", on);
      ws!.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true } }));
    });
    /** until the studio is drawn; `old` marks the page a reload replaces */
    const ready = async () => { while (!(await page(() => !!document.querySelector(".playlist") && !(window as any).old).catch(() => false))) await new Promise((r) => setTimeout(r, 50)); };
    /** the windows on each side (the tab in front marked *), the floating ones, and whether the Playlist overlaps a dock */
    const layout = () => page(async () => {
      await new Promise((r) => setTimeout(r, 120)); // a repaint
      const side = (d: string) => [...document.querySelectorAll(`.dock.${d} .tab`)].map((t) => t.querySelector("b")!.textContent + (t.getAttribute("aria-selected") === "true" ? "*" : "")).join(" ");
      const p = document.querySelector(".playlist")!.getBoundingClientRect(), d = [...document.querySelectorAll(".dock")].map((e) => e.getBoundingClientRect());
      return { left: side("left"), bottom: side("bottom"), right: side("right"), float: [...document.querySelectorAll(".win .tbar b")].map((e) => e.textContent).join(" "), covered: d.some((r) => r.left < p.right - 1 && r.right > p.left + 1 && r.top < p.bottom - 1 && r.bottom > p.top + 1) };
    });
    /** drag a title or tab to a point, given as a fraction of the window */
    const drag = (name: string, fx: number, fy: number) => page(async (name: string, fx: number, fy: number) => {
      const el = [...document.querySelectorAll(".tab, .tbar")].find((e) => e.querySelector("b")!.textContent === name)!, b = el.getBoundingClientRect(), x = fx * (innerWidth - 1), y = fy * (innerHeight - 1);
      const ev = (t: Element, type: string, clientX: number, clientY: number) => t.dispatchEvent(new PointerEvent(type, { clientX, clientY, bubbles: true, cancelable: true }));
      ev(el, "pointerdown", b.left + 9, b.top + 9);
      ev(document.body, "pointermove", b.left + 40, b.top - 30); ev(document.body, "pointermove", x, y); ev(document.body, "pointerup", x, y);
    }, name, fx, fy);
    const key = (k: string) => page((k: string) => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); }, k);

    await ready();
    assert.deepEqual(await layout(), { left: "", bottom: "Channel rack* Piano roll Mixer", right: "Monitor*", float: "", covered: false });
    await drag("Piano roll", 0.4, 0.3);
    assert.deepEqual(await layout(), { left: "", bottom: "Channel rack* Mixer", right: "Monitor*", float: "Piano roll", covered: false });
    await drag("Piano roll", 1, 0.3); await drag("Mixer", 0, 0.5);
    const want = { left: "Mixer*", bottom: "Channel rack*", right: "Piano roll* Monitor", float: "", covered: false };
    assert.deepEqual(await layout(), want);
    await page(() => { (window as any).old = 1; location.reload(); }); await ready();
    assert.deepEqual(await layout(), want);
    await key("F11"); assert.equal((await layout()).right, "Piano roll Monitor*", "F11 brings a hidden tab to the front");
    await key("F11"); assert.equal((await layout()).right, "Piano roll*", "and closes it when it is in front");
  } finally {
    ws?.close(); c.kill(); await gone; await s.close(); rmSync(dir, { recursive: true, force: true });
  }
});
