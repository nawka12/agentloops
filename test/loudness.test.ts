import { test } from "node:test";
import assert from "node:assert/strict";
import { balance, BANDS, bandPower, measure } from "../src/loudness.ts";

/** 16-bit stereo WAV with the 44-byte header renderWav writes; `amp(t)` is each channel's sample at time t (full scale 1) */
function wav(seconds: number, amp: (t: number, i: number) => number, rate = 44100) {
  const n = Math.round(seconds * rate), data = n * 4, b = Buffer.alloc(44 + data);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(data, 40);
  for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, amp(i / rate, c))) * 32767), 44 + 4 * i + 2 * c);
  return b;
}
const sine = (db: number) => (t: number) => 10 ** (db / 20) * Math.sin(2 * Math.PI * 1000 * t);

test("EBU Tech 3341: a 1 kHz stereo sine at -23 dBFS reads -23.0 LUFS and -23.0 dB peak, at 44.1 and 48 kHz", () => {
  for (const rate of [44100, 48000]) {
    const r = measure(wav(20, sine(-23), rate), []);
    assert.ok(Math.abs(r.lufs! + 23) <= 0.1, `${rate}: ${r.lufs}`);
    assert.ok(Math.abs(r.peakDb! + 23) <= 0.1, `${rate}: ${r.peakDb}`);
  }
});

test("spans: a loud part then a part 10 LU quieter", () => {
  const r = measure(wav(20, (t) => t < 10 ? sine(-23)(t) : sine(-33)(t)), [[0, 10], [10, 20]]);
  assert.ok(Math.abs(r.spans[0].lufs! + 23) <= 0.2, JSON.stringify(r.spans));
  assert.ok(Math.abs(r.spans[1].lufs! + 33) <= 0.2, JSON.stringify(r.spans));
});

test("an all-zero span is silent: lufs and peakDb null; a span under 400 ms has no lufs", () => {
  const r = measure(wav(2, () => 0), [[0, 1]]);
  assert.deepEqual(r.spans[0], { lufs: null, peakDb: null });
  assert.deepEqual(r.lufs, null);
  const s = measure(wav(2, sine(-20)), [[0, 0.3]]);
  assert.deepEqual(s.spans[0].lufs, null);
  assert.ok(s.spans[0].peakDb! > -21);
});

const db = (p: number) => 10 * Math.log10(p), tone = (hz: number, a: number) => (t: number) => a * Math.sin(2 * Math.PI * hz * t);

test("bandPower: a sine reads A²/2 in its band, others 30 dB lower; spans separate; 44.1 and 48 kHz", () => {
  for (const rate of [44100, 48000]) {
    for (const [hz, band] of [[100, "low"], [4000, "high"]] as const) {
      const r = bandPower(wav(4, tone(hz, 0.5), rate), []), d = r.whole.map(db);
      assert.ok(Math.abs(d[BANDS.indexOf(band)] - db(0.125)) <= 0.5, `${rate} ${hz}: ${d}`);
      d.forEach((x, i) => assert.ok(i === BANDS.indexOf(band) || x < d[BANDS.indexOf(band)] - 30, `${rate} ${hz}: ${d}`));
    }
    const r = bandPower(wav(8, (t) => t < 4 ? tone(100, 0.5)(t) : tone(4000, 0.5)(t), rate), [[0, 4], [4, 8]]);
    assert.ok(r.spans[0][1] > 100 * r.spans[0][3] && r.spans[1][3] > 100 * r.spans[1][1], JSON.stringify(r.spans));
    assert.ok(Math.abs(db(r.spans[0][1]) - db(0.125)) <= 0.5 && Math.abs(db(r.spans[1][3]) - db(0.125)) <= 0.5);
  }
});

/** a part from per-frame band powers of one span (`plays` false: it only has a tail there); all-zero frames are silence */
const part = (id: string, frames: number[][], plays = true, lufs: number | null = null) => ({ id, plays: [plays], lufs: [lufs], frames: [frames],
  spans: [frames.reduce((t, f) => t.map((v, b) => v + f[b] / frames.length), [0, 0, 0, 0, 0])] });
const flat = (n: number, p: number[]) => Array.from({ length: n }, () => p);

test("balance: shares per band, a part under 5% of every band is buried", () => {
  const [a] = balance([part("bass", flat(20, [0, 0.6, 0, 0, 0])), part("drums", flat(20, [0, 0.4, 0.5, 0.2, 0.1])), part("pad", flat(20, [0, 0, 0.005, 0, 0]))]);
  assert.deepEqual(a.bands.low.parts, { bass: 60, drums: 40 });
  assert.deepEqual(a.bands.mid.parts, { drums: 99 });
  assert.equal(a.bands.low.db, 0);
  assert.equal(a.bands.sub.db, null);
  assert.deepEqual(a.buried, ["pad"]);
});

test("balance: a sparse part that is loud while it plays is not buried; one 20 dB under the rest while it plays is", () => {
  const burst = Array.from({ length: 100 }, (_, i) => i < 5 ? [0, 0, 1, 0, 0] : [0, 0, 0, 0, 0]); // 5% of the frames
  const [a] = balance([part("steady", flat(100, [0, 0, 1, 0, 0])), part("chop", burst)]);
  assert.ok(!(a.bands.mid.parts.chop >= 5), "averaged over the span it would be under 5%: " + JSON.stringify(a.bands.mid.parts));
  assert.deepEqual(a.buried, []);
  assert.deepEqual(balance([part("steady", flat(100, [0, 0, 1, 0, 0])), part("quiet", flat(100, [0, 0, 0.01, 0, 0]))])[0].buried, ["quiet"]);
});

test("balance: a part with no notes in a span is never buried, even with a tail; a silent one neither", () => {
  const [a] = balance([part("bass", flat(20, [0, 1, 0, 0, 0])), part("pad", flat(20, [0, 0, 0.001, 0, 0]), false), part("lead", flat(20, [0, 0, 0, 0, 0]), false)]);
  assert.deepEqual(a.buried, []);
  assert.ok(a.bands.mid.db !== null, "the tail still counts toward the band");
});

test("balance: a note across sections is a tail where the stem is 20 dB+ under its own loudest section or silent; turned down everywhere it is buried", () => {
  const two = (id: string, lufs: (number | null)[], p: number[][]) => ({ id, plays: [true, true], lufs, frames: p.map((x) => flat(20, x)), spans: p });
  const band = [[0, 0, 1, 0, 0], [0, 0, 1, 0, 0]], tail = [[0, 0, 1, 0, 0], [0, 0, 0.001, 0, 0]];
  const [a, b] = balance([two("mix", [-10, -10], band), two("vox", [-14, -40], tail), two("chat", [-16, null], tail)]);
  assert.deepEqual(a.buried, []);
  assert.deepEqual(b.buried, [], "tails after the vocal WAV goes quiet");
  assert.deepEqual(balance([two("mix", [-10, -10], band), two("vox", [-42, -42], [[0, 0, 0.001, 0, 0], [0, 0, 0.001, 0, 0]])]).map((x) => x.buried), [["vox"], ["vox"]]);
});

test("balance: a part alone in its band but 35 dB under the section is buried; at 25 dB under it is not", () => {
  const at = (db: number) => balance([part("mix", flat(20, [0, 0, 1, 0, 0]), true, -12), part("ping", flat(20, [0, 1, 0, 0, 0]), true, -12 - db)])[0];
  assert.deepEqual(at(35).bands.low.parts, { ping: 100 });
  assert.deepEqual(at(35).buried, ["ping"]);
  assert.deepEqual(at(25).buried, []);
});
