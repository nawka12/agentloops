import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../src/engine.ts";
import { score } from "../src/cli.ts";
import { validate } from "../src/project.ts";

const p1 = () => JSON.parse(readFileSync(new URL("../examples/p1.alp.json", import.meta.url), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "alp-"));

test("P1 renders in 3 passes; Master gets exactly the approved pass-3 draft", async () => {
  const proj = { p: p1(), dir: tmp() };
  assert.deepEqual(validate(proj.p), []);
  const r = await render(proj, { input: { topic: "CRDTs" } });
  assert.equal(r.passes, 3);
  assert.equal(r.master.length, 1);
  assert.match(r.master[0].text, /^Revision \(pass 3\)/);
  assert.equal(r.voicesRun, 6); // writer + critic x 3 passes
  assert.equal(r.stopped, null);
});

test("a second render with cache prefer runs 0 fresh voices at cost 0", async () => {
  const proj = { p: p1(), dir: tmp() };
  const r1 = await render(proj, { input: { topic: "CRDTs" } });
  const r2 = await render(proj, { input: { topic: "CRDTs" }, cache: "prefer" });
  assert.equal(r2.voicesRun, 0);
  assert.equal(r2.cacheHits, 6);
  assert.equal(r2.costUsd, 0);
  assert.equal(r2.master.length, 1);
  assert.equal(r2.master[0].text, r1.master[0].text);
  // a different trigger payload must not hit the cache
  assert.equal((await render(proj, { input: { topic: "other" }, cache: "prefer" })).cacheHits, 0);
});

test("validate reports a bus send cycle with a JSON Pointer path", () => {
  const p = p1();
  p.mixer.buses[2].sends.push({ to: "draft", mode: "all" }); // final -> draft -> final
  const errs = validate(p);
  const cyc = errs.find((e) => /cycle/i.test(e.message));
  assert.ok(cyc, JSON.stringify(errs));
  assert.match(cyc.path, /^\/mixer\/buses\/\d+\/sends\/\d+$/);
  assert.ok(cyc.fix);

  const q = p1();
  q.patterns[0].notes.critic[0].start = "0:00";
  q.patterns[0].notes.critic[0].key = 99;
  const paths = validate(q).map((e) => e.path);
  assert.ok(paths.includes("/patterns/0/notes/critic/0/start"));
  assert.ok(paths.includes("/patterns/0/notes/critic/0/key"));
});

test("a 3-note chord runs 3 voices concurrently; the next note waits for all of them", async () => {
  // scripts are sandboxed (no shared globals), so concurrency is read off the wall-clock intervals they report
  const ch = (id: string, code: string, keys: number[]) => ({
    id, name: id, generator: { plugin: "script", params: { code } },
    keymap: keys.map((key) => ({ key, name: `k${key}`, template: "x" })), inputs: [], polyphony: 4,
  });
  const chord = "const s = Date.now(); await new Promise(r => setTimeout(r, 30 + ctx.note.key)); return { json: { chord: [s, Date.now()] } };";
  const second = "return { json: { next: Date.now() } };";
  const p = {
    format: "agentloops/1", name: "chord",
    channels: [ch("a", chord, [60, 62, 64]), ch("b", second, [60])],
    patterns: [{ id: "p", notes: {
      a: [60, 62, 64].map((key) => ({ start: 0, len: 96, key })),
      b: [{ start: 96, len: 96, key: 60 }] } }],
    arrangements: [{ id: "m", clips: [{ ref: "p", start: 0, len: 384 }] }],
  };
  assert.deepEqual(validate(p), []);
  const r = await render({ p, dir: tmp() });
  const chords = r.master.map((f: any) => f.json?.chord).filter(Boolean) as number[][], next = r.master.map((f: any) => f.json?.next).find(Boolean) as number;
  assert.equal(chords.length, 3);
  assert.ok(Math.max(...chords.map((c) => c[0])) < Math.min(...chords.map((c) => c[1]))); // all three were running at once
  assert.ok(next >= Math.max(...chords.map((c) => c[1]))); // the next note started after all of them finished
  assert.equal(r.voicesRun, 4);
  assert.equal(r.master.length, 4); // unrouted channels go to Master
});

test("a validator retry's valid output is what the take records and the cache replays", async () => {
  const p = {
    format: "agentloops/1", name: "retry",
    channels: [{ id: "c", name: "c", output: "review", retries: 1, inputs: [],
      generator: { plugin: "script", params: { code: "return ctx.attempt === 1 ? { json: {} } : { json: { approved: true } };" } },
      keymap: [{ key: 60, name: "k", template: "x" }] }],
    patterns: [{ id: "p", notes: { c: [{ start: 0, len: 96, key: 60 }] } }],
    arrangements: [{ id: "m", clips: [{ ref: "p", start: 0, len: 384 }] }],
    mixer: { buses: [{ id: "review", name: "review", slots: [{ plugin: "fx.validator", params: { onFail: "retry", schema: { type: "object", required: ["approved"] } } }] }] },
  };
  assert.deepEqual(validate(p), []);
  const proj = { p, dir: tmp() };
  const r1 = await render(proj);
  assert.deepEqual(r1.master[0].json, { approved: true });
  const r2 = await render(proj, { cache: "prefer" });
  assert.equal(r2.voicesRun, 0); // replayed the valid retry output, no fresh generation
  assert.equal(r2.cacheHits, 1);
  assert.deepEqual(r2.master[0].json, { approved: true });
});

test("an instrument channel is just {id, name, sound}: it takes any key 0-127, and its voices are named by FL pitch", async () => {
  const p = {
    format: "agentloops/1", name: "inst",
    channels: [{ id: "i", name: "I", sound: "pluck" }],
    patterns: [{ id: "p", steps: { i: [1] }, notes: { i: [{ start: 24, len: 24, key: 0, text: "lo" }, { start: 48, len: 24, key: 69, text: "mid" }, { start: 72, len: 24, key: 127, text: "hi" }] } }],
    arrangements: [{ id: "m", clips: [{ ref: "p", start: 0, len: 384 }] }],
  };
  assert.deepEqual(validate(p), []);
  const r = await render({ p, dir: tmp() });
  assert.equal(r.voicesRun, 4);
  assert.deepEqual(r.master.map((f: any) => f.text), ["", "lo", "mid", "hi"]); // the note text goes through; the step has none
  const named = JSON.parse(JSON.stringify(p)); named.channels[0].generator = { plugin: "script", params: { code: "return ctx.note.name;" } };
  assert.deepEqual((await render({ p: named, dir: tmp() })).master.map((f: any) => f.text), ["C5", "C0", "A5", "G10"]); // the default instruction's name, FL naming
  p.patterns[0].notes.i[0].key = 128; (p.patterns[0].notes.i[1] as any).key = 1.5;
  assert.deepEqual(validate(p).map((e) => e.path), ["/patterns/0/notes/i/0/key", "/patterns/0/notes/i/1/key"]);
});

test("a channel with a keymap still rejects a key outside it, and says the keymap can go", () => {
  const p = JSON.parse(readFileSync(new URL("../examples/p1.alp.json", import.meta.url), "utf8"));
  p.patterns[0].notes.critic[0].key = 99;
  const e = validate(p).find((x) => x.path === "/patterns/0/notes/critic/0/key")!;
  assert.match(e.message, /^Key 99 is not in the keymap of channel 'critic'$/);
  assert.match(e.fix, /leave the keymap out/);
});

test("score: a clip on a track the song doesn't name gets its own line", () => {
  const p = { format: "agentloops/1", name: "t", channels: [{ id: "c", sound: "pluck" }], patterns: [{ id: "a", name: "Verse", notes: { c: [{ start: 0 }] } }, { id: "b", name: "Layer", notes: { c: [{ start: 0 }] } }],
    arrangements: [{ id: "m", tracks: [{ name: "Band" }], clips: [{ ref: "a", track: 0, start: "1:01" }, { ref: "b", track: 2, start: "1:01" }] }] };
  assert.match(score(p), /^ {2}Band +\|Verse[^]*^ {2}Track 2 +\|\s*\n {2}Track 3 +\|Layer/m);
});

test("score: SECTIONS counts the audible parts and notes per bar of each section, and warns above 8 parts", () => {
  const p = {
    format: "agentloops/1", name: "dense",
    channels: Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, name: `C${i}`, sound: "pluck", ...(i === 9 ? { mute: true } : {}) })),
    patterns: [
      { id: "a", name: "Wall", steps: { c0: [1, 1] }, notes: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`c${i + 1}`, [{ start: 0, key: 60 + i }]])) }, // c1-c8 play, c9 is muted
      { id: "b", name: "Thin", lengthSteps: 32, notes: { c0: [{ start: 0 }, { start: 24 }], c1: [{ start: 0 }, { start: 24 }] } },
    ],
    arrangements: [{ id: "m", name: "Main", clips: [{ ref: "a", start: "1:01" }, { ref: "b", start: "2:01" }] }],
  };
  assert.deepEqual(validate(p), []);
  const out = score(p), sec = out.split("\n").filter((l) => /^ {2}\d+:\d\d–/.test(l));
  assert.match(out, /ARRANGEMENT Main[^]*\nSECTIONS {2}parts · notes per bar\n/);
  assert.match(sec[0], /^ {2}1:01–2:01 +Wall +9 parts · 10 notes\/bar +← 9 parts: 6–8 at most$/); // 2 step notes + 8 notes: muted c9 is left out of both
  assert.match(sec[1], /^ {2}2:01–4:01 +Thin +2 parts · 2 notes\/bar$/); // 4 notes over 2 bars; no warning
  assert.equal(sec.length, 2);
  p.channels[1].solo = true;
  assert.match(score(p), /Wall +1 part {2}· /); // only the soloed channel counts
  assert.ok(!score(p, "a").includes("SECTIONS")); // a pattern filter leaves it out
});

test("markers: validate flags a bad position, empty text and a non-array; score lists good ones by position and time", () => {
  const p: any = {
    format: "agentloops/1", name: "m", clock: { bpm: 120 }, channels: [{ id: "c", name: "C", sound: "pluck" }],
    patterns: [{ id: "a", steps: { c: [1] } }],
    arrangements: [{ id: "m", name: "Main", clips: [{ ref: "a", start: "1:01" }], markers: [{ at: "9:01", text: "vocal too quiet here" }, { at: 96, text: "kick is late" }] }],
  };
  assert.deepEqual(validate(p), []);
  const out = score(p);
  assert.match(out, /MARKERS {2}the person's notes\n {2}1:05 {2}0:00 {2}kick is late\n {2}9:01 {2}0:16 {2}vocal too quiet here/); // sorted by tick
  p.arrangements[0].markers = [{ at: "0:00", text: "x" }, { at: "2:01", text: "  " }, { text: "no at" }, null];
  assert.deepEqual(validate(p).map((e) => e.path), ["/arrangements/0/markers/0/at", "/arrangements/0/markers/1/text", "/arrangements/0/markers/2/at", "/arrangements/0/markers/3/at", "/arrangements/0/markers/3/text"]);
  assert.ok(!score(p).includes("MARKERS")); // bad ones are skipped, no crash
  p.arrangements[0].markers = "nope";
  assert.deepEqual(validate(p).map((e) => e.path), ["/arrangements/0/markers"]);
  assert.ok(!score(p).includes("MARKERS"));
});

test("from: earlier notes don't run, a note sounding at from starts partway in (offset), a note at from runs normally, and the first barrier is at from", async () => {
  const p = {
    format: "agentloops/1", name: "from", channels: [{ id: "v", name: "V", sound: "pluck" }],
    patterns: [{ id: "p", notes: { v: [{ start: 0, len: 96, key: 60, text: "before" }, { start: 96, len: 192, key: 60, text: "straddle" }, { start: 192, len: 24, key: 60, text: "at" }, { start: 300, len: 24, key: 60, text: "after" }] } }],
    arrangements: [{ id: "m", clips: [{ ref: "p", start: 0, len: 384 }] }],
  };
  assert.deepEqual(validate(p), []);
  const ev: any[] = [];
  await render({ p, dir: tmp() }, { from: 192, onEvent: (e) => ev.push(e) });
  assert.equal(ev.find((e) => e.type === "barrier").tick, 192);
  assert.equal(ev.filter((e) => e.type === "barrier" && e.tick < 192).length, 0);
  const starts = ev.filter((e) => e.type === "voice" && e.phase === "start").sort((a, b) => a.tick - b.tick);
  assert.deepEqual(starts.map((e) => e.text), ["straddle", "at", "after"]);
  assert.deepEqual(starts.map((e) => [e.tick, e.len, e.offset]), [[96, 96, 96], [192, 24, undefined], [300, 24, undefined]]); // tick stays the note's own start; len is what remains
  const all: any[] = [];
  await render({ p, dir: tmp() }, { onEvent: (e) => all.push(e) });
  assert.equal(all.filter((e) => e.type === "voice" && e.phase === "start").length, 4); // no from: unchanged
  assert.ok(all.every((e) => e.offset === undefined));
  const lp = { ...p, arrangements: [{ id: "m", clips: [{ ref: "p", start: 0, len: 384, loop: { max: 2 } }, { ref: "p", start: 384, len: 384 }] }] }, lev: any[] = []; // a loop that ends at from doesn't rewind
  await render({ p: lp, dir: tmp() }, { from: 384, onEvent: (e) => lev.push(e) });
  assert.deepEqual(lev.filter((e) => e.type === "voice" && e.phase === "start").map((e) => e.tick).sort((a, b) => a - b), [384, 480, 576, 684]);
  assert.equal(lev.filter((e) => e.type === "pass").length, 0);
});
