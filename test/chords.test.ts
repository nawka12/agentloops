// Chord charts: parsing, following channels, clashes, and how they reach the score, the engine's plan, the studio and a script's rerun.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chart, clash, followNotes } from "../src/chords.ts";
import { score } from "../src/cli.ts";
import { compile, validate } from "../src/project.ts";
import { studio } from "../src/studio.ts";

const BAR = 384;
const song = (pat: any = {}) => ({
  format: "agentloops/1", name: "Chords", clock: { bpm: 120 },
  channels: [{ id: "pad", sound: "pad" }, { id: "bass", sound: "sub" }, { id: "lead", sound: "flute" }, { id: "drums", sound: "drums" }, { id: "agent", generator: { plugin: "script", params: { code: "return 'x';" } }, keymap: [{ key: 60, name: "go" }] }],
  patterns: [{ id: "a", name: "A", lengthSteps: 64, chords: "Dm7 | Bbmaj7 | Gm7 | C7sus4 A7", follow: { pad: {}, bass: { part: "bass", rhythm: "x---x---x---x---" } }, ...pat }],
  arrangements: [{ id: "main", clips: [{ ref: "a", start: "1:01" }] }],
});
const pcs = (ns: { key: number }[]) => [...new Set(ns.map((n) => n.key % 12))].sort((a, b) => a - b);

test("a chart: bars, split bars, slash chords, N.C., repeats, and what it refuses", () => {
  const c = chart("| Dm7 | F/A N.C. |", 4 * BAR);
  assert.deepEqual(c.map((x) => [x.name, x.s, x.len]), [["Dm7", 0, 384], ["F/A", 384, 192], ["N.C.", 576, 192], ["Dm7", 768, 384], ["F/A", 1152, 192], ["N.C.", 1344, 192]]);
  assert.deepEqual([c[0].pcs, c[1].bass, c[2].pcs], [[2, 5, 9, 0], 9, []]);
  // the spellings the song agents' generators use
  for (const n of ["Csus4", "Bbmaj9", "G7sus4", "C6/9", "C11", "Bbm6", "C#o7", "DmMaj7", "Em7b5", "A7b9", "C13", "Dsus", "Bbadd9", "Ebmaj9", "C/Bb", "Am", "B"]) assert.equal(chart(n, BAR)[0].name, n);
  assert.deepEqual(chart("C6/9", BAR)[0].pcs.toSorted((a, b) => a - b), [0, 2, 4, 7, 9]);
  for (const [bad, why] of [["Hm7", /unknown chord 'Hm7'/], ["Cfoo", /unknown chord/], ["C constructor", /unknown chord/], ["C | | G", /bar 2 .* empty/], ["C F G", /3 chords/], ["C | F | G", /3 bars but the pattern has 2/], ["", /text/], [7, /text/]] as const) assert.throws(() => chart(bad, 2 * BAR), why);
});

test("following: every chord's notes, in range and close together; bass, arp and rhythm", () => {
  const prog = chart("Fmaj9 | Em7 A7 | Dm9 | Gm9 C13", 4 * BAR), pad = followNotes(prog, {}, 4 * BAR);
  let prev: number[] = [];
  for (const c of prog) {
    const ns = pad.filter((n) => n.start === c.s), ks = ns.map((n) => n.key);
    assert.ok(ns.length >= 3 && ns.length <= 4 && ns.every((n) => n.len === c.len && c.pcs.includes(n.key % 12)), c.name);
    assert.ok(Math.min(...ks) >= 43 && Math.max(...ks) <= 67, `${c.name}: ${ks}`);
    if (prev.length) assert.ok(ks.every((k) => Math.min(...prev.map((q) => Math.abs(q - k))) <= 4), `${c.name} moves smoothly: ${prev} -> ${ks}`);
    prev = ks;
  }
  assert.equal(pad.length, prog.length * 4);
  const two = chart("C F/A", BAR);
  assert.deepEqual(followNotes(two, { part: "bass" }, BAR), [{ start: 0, len: 192, key: 36 }, { start: 192, len: 192, key: 33 }]);
  assert.deepEqual(followNotes(two, { part: "bass", rhythm: "x-.." }, BAR).map((n) => [n.start, n.len]), [[0, 48], [96, 48], [192, 48], [288, 48]]);
  assert.deepEqual(followNotes(two, { part: "bass", rhythm: "x-----------|----" }, BAR).map((n) => [n.start, n.len]), [[0, 192], [192, 192]], "a held note restarts on the new chord");
  const arp = followNotes(two, { part: "arp", rhythm: "x" }, BAR);
  assert.equal(arp.length, 16); assert.deepEqual(pcs(arp.slice(0, 8)), [0, 4, 7]); assert.deepEqual(pcs(arp.slice(8)), [0, 5, 9]);
  assert.equal(arp[3].key, arp[0].key + 12, "a triad's arp tops out an octave up");
  assert.deepEqual(followNotes(chart("N.C. C", BAR), {}, BAR).map((n) => n.start), [192, 192, 192]);
});

test("clash: only a held note a semitone above a chord tone", () => {
  const c = chart("Dm7 | C", 2 * BAR), at = (key: number, start = 0, len = 96) => clash(c, { start, len, key });
  assert.deepEqual(at(73), { at: 0, chord: "Dm7", tone: 72 }); // C# over the C of Dm7
  assert.equal(at(73, 0, 72), undefined, "a passing note is fine");
  assert.equal(at(76), undefined, "a 9th is fine");
  assert.equal(at(77), undefined, "F is in Dm7");
  assert.deepEqual(at(77, 192, 384), { at: 384, chord: "C", tone: 76 }, "held into the next chord");
});

test("the song: validation, the plan, the score and the clash list", () => {
  assert.deepEqual(validate(song()), []);
  const notes = compile(song(), {}).clips[0].notes;
  assert.equal(notes.filter((n: any) => n.ch === "pad").length, 5 * 4); assert.equal(notes.filter((n: any) => n.ch === "bass").length, 16);
  assert.ok(notes.every((n: any, i: number) => !i || notes[i - 1].start <= n.start));
  const txt = score(song({ notes: { lead: [{ start: "1:05", len: 96, key: 73 }], drums: [{ start: "1:01", len: 384, key: 49 }] } }));
  assert.match(txt, /CHORDS {2}Dm7 \| Bbmaj7/); assert.match(txt, /4 parts/); assert.match(txt, /follows the chords: bass/);
  assert.match(txt, /CLASHES[^\n]*\n {4}lead {2}1:05 {2}C#6 over Dm7 \(its C6\)\n/); assert.doesNotMatch(txt, /drums .* over/);

  const errs = (pat: any) => validate(song(pat)).map((e) => `${e.path} ${e.message}`).join("\n");
  assert.match(errs({ chords: "Dm7 | Xb" }), /^\/patterns\/0\/chords unknown chord 'Xb'$/);
  assert.match(errs({ chords: undefined }), /follow\/pad .*follows chords the pattern does not have/);
  assert.match(errs({ follow: { drums: {} } }), /drums has no pitch/); assert.match(errs({ follow: { agent: {} } }), /has a keymap/); assert.match(errs({ follow: { nope: {} } }), /Unknown channel/);
  assert.match(errs({ follow: { pad: { part: "toString" } } }), /Unknown part/); assert.match(errs({ follow: { pad: { rhythm: "----" } } }), /Bad rhythm/); assert.match(errs({ follow: { pad: { around: 200 } } }), /Bad key/); assert.match(errs({ follow: { pad: null } }), /needs an object/);
  assert.doesNotThrow(() => score(song({ chords: "Dm7 | Xb", follow: { pad: null } })), "a half-built song still draws");
});

test("studio: the state carries what the page draws, and a script's rerun keeps chords changed in the studio", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "alp-chords-")), "song.alp.json"), lead = { lead: [{ start: "1:01", len: 48, key: 74 }, { start: "1:05", len: 96, key: 73 }] };
  writeFileSync(file, JSON.stringify(song({ notes: lead })));
  const s = await studio({ file, port: 0 }), state = async () => (await fetch(`${s.url}api/state`)).json() as any;
  try {
    const h = (await state()).harmony.a;
    assert.equal(h.spans.length, 5); assert.equal(h.follow.bass.length, 16); assert.deepEqual(h.clashes.map((c: any) => [c.ch, c.j, c.chord]), [["lead", 1, "Dm7"]]);
    const r = await fetch(`${s.url}api/patch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops: [{ op: "add", path: "/patterns/0/chords", value: "Dm9 | Bbmaj7 | Gm7 | A7" }], summary: "chords of a" }) });
    assert.equal(r.status, 200);
    writeFileSync(file, JSON.stringify({ ...song({ notes: { lead: [...lead.lead, { start: "2:01", key: 74 }] } }) })); // the script reruns with one more note
    const p = (await state()).project;
    assert.equal(p.patterns[0].chords, "Dm9 | Bbmaj7 | Gm7 | A7"); assert.equal(p.patterns[0].notes.lead.length, 3);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).patterns[0].chords, "Dm9 | Bbmaj7 | Gm7 | A7");
  } finally { await s.close(); }
});
