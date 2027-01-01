// The studio in use: windows docked as tabs, dragged out to float, dragged to an edge to dock, and remembered; views that follow the playhead; mute while a song plays. Runs the real UI in headless Chromium over its debugging port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { studio } from "../src/studio.ts";
import { which } from "../src/export.ts";

const chromium = which("chromium", "chromium-browser", "google-chrome", "google-chrome-stable");

/** the studio on `project` in a browser; `page` runs a function in it, `key` presses a key */
async function browse(project: any, run: (page: (fn: Function, ...a: any[]) => Promise<any>, key: (k: string) => Promise<any>, ready: () => Promise<void>) => Promise<void>, files: Record<string, Buffer> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "alp-windows-test-")), file = join(dir, "song.alp.json");
  writeFileSync(file, JSON.stringify(project));
  for (const k in files) writeFileSync(join(dir, k), files[k]);
  const s = await studio({ file, port: 0 });
  const c = spawn(chromium!, ["--headless=new", "--disable-gpu", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--disable-dev-shm-usage", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "chrome")}`, "--window-size=1400,900", s.url], { stdio: ["ignore", "ignore", "pipe"] });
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
    const key = (k: string) => page((k: string) => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); }, k);
    await ready();
    await run(page, key, ready);
  } finally {
    ws?.close(); c.kill(); await gone; await s.close(); rmSync(dir, { recursive: true, force: true });
  }
}

test("studio windows dock, tab, float and come back after a reload", { skip: chromium ? false : "chromium is not installed", timeout: 60_000 }, () => browse(JSON.parse(readFileSync(new URL("../examples/demo.alp.json", import.meta.url), "utf8")), async (page, key, ready) => {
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
}));

test("the Playlist and the piano roll follow the playhead until the user scrolls away", { skip: chromium ? false : "chromium is not installed", timeout: 60_000 }, () => browse({
  clock: { bpm: 480 }, channels: [{ id: "a", generator: { plugin: "script", params: { code: "return 'x';" } } }], // a bar is half a second
  patterns: [{ id: "p", lengthSteps: 64, notes: { a: [0, 1, 2, 3].map((b) => ({ start: b * 384, len: 96, key: 60 })) } }],
  arrangements: [{ id: "main", clips: [0, 1, 2].map((i) => ({ ref: "p", start: i * 1536, len: 1536 })) }],
}, async (page, key) => {
  /** watch until `until` ms have passed: how far the playhead got out of each view, and where each view was scrolled to */
  const watch = (until: number) => page(async (until: number) => {
    const out = { pl: 0, pr: 0 }, at = { pl: [0], pr: [0] }, end = performance.now() + until;
    while (performance.now() < end) {
      await new Promise((r) => requestAnimationFrame(r));
      for (const [k, head, label] of [["pl", ".ph.song:not(.ph-head)", ".pl-labels"], ["pr", ".ph.pat", ".pr-keys"]] as const) {
        const v = document.querySelector(`.${k}-scroll`)!, h = document.querySelector(head)?.getBoundingClientRect();
        if (!h?.width || !document.body.classList.contains("running")) continue;
        out[k] = Math.max(out[k], document.querySelector(label)!.getBoundingClientRect().right - h.left, h.left - v.getBoundingClientRect().right);
        if (at[k].at(-1) !== Math.round(v.scrollLeft)) at[k].push(Math.round(v.scrollLeft));
      }
    }
    return { out, at };
  }, until);
  const frames = await page(async () => { // a stopped studio sleeps: one repaint a second, not one per frame
    let n = 0; const raf = window.requestAnimationFrame; window.requestAnimationFrame = (f) => { n++; return raf(f); };
    await new Promise((r) => setTimeout(r, 1500)); window.requestAnimationFrame = raf; return n;
  });
  assert.ok(frames <= 4, `${frames} frames in 1.5 s with nothing playing`);
  await key("F7"); await key("l"); await key(" "); // the piano roll in front, SONG, Play: 12 bars in 6 s
  const a = await watch(5000);
  assert.equal(await page(() => document.documentElement.getAttribute("style")), null, "the playhead is not a property of the root: that restyles every element, every frame");
  assert.ok(a.out.pl <= 2 && a.out.pr <= 2, `the playhead stays in view: ${JSON.stringify(a)}`);
  assert.ok(a.at.pl.length === 2 && a.at.pr.length >= 5, `a page at a time, and back when the pattern starts over: ${JSON.stringify(a.at)}`);
  await watch(1800); // to the end
  await key(" "); await watch(600);
  await page(() => { document.querySelector(".pl-scroll")!.scrollLeft = 700; }); // ahead of the playhead, which then arrives and passes
  const b = await watch(5000);
  assert.ok(b.at.pl.length === 2 && b.at.pl[1] === 700 && b.out.pl > 50, `scrolled away, the Playlist stays: ${JSON.stringify(b)}`);
  assert.ok(b.out.pr <= 2, `and the piano roll, not touched, still follows: ${JSON.stringify(b)}`);
}));

test("a recording plays from the first Play, is muted at once, and joins in when unmuted mid-song", { skip: chromium ? false : "chromium is not installed", timeout: 60_000 }, () => {
  const wav = Buffer.alloc(44 + 44100 * 2 * 8); // 8 s of silence, 16-bit mono
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  return browse({
    clock: { bpm: 120 }, channels: [{ id: "vox", name: "Vox", sound: "sample", samples: { 60: "vox.wav" } }], // a bar is 2 s
    patterns: [{ id: "p", lengthSteps: 64, notes: { vox: [{ start: 0, len: 1536, key: 60 }] } }], arrangements: [{ id: "main", clips: [{ ref: "p", start: 0, len: 1536 }] }],
  }, async (page, key) => {
    await page(() => {
      const w = window as any, start = AudioBufferSourceNode.prototype.start, ramp = AudioParam.prototype.setTargetAtTime; w.starts = []; w.ramps = [];
      AudioBufferSourceNode.prototype.start = function (t?: number, off = 0) { w.starts.push(off); return start.call(this, t, off); };
      AudioParam.prototype.setTargetAtTime = function (v, t, k) { w.ramps.push(v); return ramp.call(this, v, t, k); };
      w.light = () => { w.ramps = []; document.querySelector<HTMLElement>(".tlabel .led")!.click(); return w.ramps; }; // what the click itself did to the sound
    });
    const starts = () => page(() => (window as any).starts), wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), click = () => page(() => (window as any).light());
    await key("l"); await key(" "); await wait(700);
    assert.deepEqual(await starts(), [0], "the first Play has the recording, from its start");
    assert.deepEqual([...new Set(await click())], [0], "muted by the click, before the server answers"); assert.deepEqual([...new Set(await click())], [1]);
    await wait(300); assert.deepEqual(await starts(), [0], "it was still running: nothing to start again");
    await key(" "); await wait(400); await click(); await wait(300); await key(" "); await wait(1500);
    assert.deepEqual(await starts(), [0], "muted when its note came: not played");
    await click(); await wait(200);
    const s = await starts(); assert.equal(s.length, 2); assert.ok(s[1] > 1 && s[1] < 2.2, `unmuted about 1.5 s in, it plays from there: ${s[1]}`);
  }, { "vox.wav": wav });
});
