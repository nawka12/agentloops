// 8-bit sounds: the NES pulse leads, 12.5%, 25% and 50% wide, and the `chipkit` drums (slice 18), and `chippiano` (slice 19). The renders run in headless Chromium.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { studio } from "../src/studio.ts";
import { which } from "../src/export.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const chromium = which("chromium", "chromium-browser", "google-chrome", "google-chrome-stable"), skip = chromium ? false : "chromium is not installed";
const hz = (key: number) => 440 * 2 ** ((key - 69) / 12);
const ch = (id: string, sound: string) => ({ id, name: id, sound, generator: { plugin: "script", params: { code: "return 'x';" } }, keymap: [{ key: 69, name: "a", template: "x" }] });

async function render(project: any) {
  const dir = mkdtempSync(join(tmpdir(), "alp-chip-test-")), file = join(dir, "song.alp.json");
  writeFileSync(file, JSON.stringify(project));
  const s = await studio({ file, port: 0 }), client = new Client({ name: "claude-code", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", join(root, "src/cli.ts"), "mcp", "--project", file, "--scope", "edit"] }));
  try {
    const r: any = await client.callTool({ name: "audio_export", arguments: { file: "chip.wav" } });
    if (r.isError) throw new Error(r.content[0].text);
    const b = readFileSync(JSON.parse(r.content[0].text).file), rate = b.readUInt32LE(24), n = (b.length - 44) / 4, l = new Float32Array(n), r2 = new Float32Array(n);
    for (let i = 0; i < n; i++) { l[i] = b.readInt16LE(44 + i * 4) / 32768; r2[i] = b.readInt16LE(46 + i * 4) / 32768; }
    return { rate, l, r: r2 };
  } finally { await client.close(); await s.close(); }
}
/** the level (dB) of frequency f in the `len` seconds from `from`: a Hann-windowed Goertzel */
function level(w: { rate: number; l: Float32Array }, f: number, from: number, len: number) {
  const k = 2 * Math.cos((2 * Math.PI * f) / w.rate), n = Math.round(len * w.rate), i0 = Math.round(from * w.rate); let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const s0 = w.l[i0 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) + k * s1 - s2; s2 = s1; s1 = s0; }
  return 10 * Math.log10(Math.max(1e-18, s1 * s1 + s2 * s2 - k * s1 * s2));
}

// 120 BPM, no master stage: A4 on `pulse12` in bar 1, `pulse25` in bar 2, `pulse50` in bar 3. A pulse of duty d has harmonic n at |sin(πnd)| / n: 12.5% has no 8th, 25% no 4th or 8th, 50% no even ones
test("pulse leads: 12.5%, 25% and 50% duty, unfiltered", { skip, timeout: 120_000 }, async (t) => {
  const w = await render({
    format: "agentloops/1", name: "Chip", clock: { bpm: 120 }, mix: { master: "none" },
    channels: [ch("p12", "pulse12"), ch("p25", "pulse25"), ch("p50", "pulse50")],
    patterns: [{ id: "p", lengthSteps: 48, notes: { p12: [{ start: 0, len: 192, key: 69 }], p25: [{ start: 384, len: 192, key: 69 }], p50: [{ start: 768, len: 192, key: 69 }] } }],
    arrangements: [{ id: "a", clips: [{ ref: "p", start: "1:01" }] }],
  });
  for (const [name, at, duty] of [["pulse12", 0, 0.125], ["pulse25", 2, 0.25], ["pulse50", 4, 0.5]] as const) {
    const h = (n: number) => level(w, hz(69) * n, at + 0.2, 0.6) - level(w, hz(69), at + 0.2, 0.6), want = (n: number) => 20 * Math.log10(Math.abs(Math.sin(Math.PI * n * duty)) / n / Math.sin(Math.PI * duty));
    t.diagnostic(`${name}: harmonics 2-8 ${[2, 3, 4, 5, 6, 7, 8].map((n) => h(n).toFixed(1)).join(" ")} dB under the fundamental; 23rd ${h(23).toFixed(1)} (want ${want(23).toFixed(1)})`);
    for (const n of [2, 3, 4, 5, 6, 7, 8]) {
      if (want(n) > -40) assert.ok(Math.abs(h(n) - want(n)) < 2, `${name}: harmonic ${n} at ${h(n).toFixed(1)} dB, want ${want(n).toFixed(1)}`);
      else assert.ok(h(n) < -40, `${name}: harmonic ${n} should vanish, at ${h(n).toFixed(1)} dB`);
    }
    assert.ok(Math.abs(h(23) - want(23)) < 3, `${name} is filtered: harmonic 23 (10 kHz) at ${h(23).toFixed(1)} dB, want ${want(23).toFixed(1)}`);
  }
});

// `chipkit`'s clap is NES noise: 1-bit, held between ticks at 8.86 kHz, so its spectrum dips to a null at 8.86 kHz and comes back as an image lobe about 13 dB down; then it is gated
test("chipkit: the clap is held 8.86 kHz noise, gated after 90 ms", { skip, timeout: 120_000 }, async (t) => {
  const w = await render({
    format: "agentloops/1", name: "Chipkit", clock: { bpm: 120 }, mix: { master: "none" },
    channels: [{ id: "k", name: "k", sound: "chipkit" }],
    patterns: [{ id: "p", lengthSteps: 16, notes: { k: [{ start: 0, len: 24, key: 39 }] } }],
    arrangements: [{ id: "a", clips: [{ ref: "p", start: "1:01" }] }],
  });
  const band = (lo: number, hi: number) => { let s = 0, n = 0; for (let f = lo; f <= hi; f += 50, n++) s += 10 ** (level(w, f, 0.005, 0.08) / 10); return 10 * Math.log10(s / n); };
  const main = band(1500, 5000), nul = band(8600, 9100), img = band(10500, 12500);
  const rms = (a: number, b: number) => { let s = 0; for (let i = Math.round(a * w.rate); i < b * w.rate; i++) s += w.l[i] ** 2; return 10 * Math.log10(s / ((b - a) * w.rate) + 1e-20); };
  t.diagnostic(`clap: 1.5-5 kHz ${main.toFixed(1)}, 8.6-9.1 kHz ${(nul - main).toFixed(1)}, 10.5-12.5 kHz ${(img - main).toFixed(1)} dB; after the gate ${(rms(0.2, 0.3) - rms(0.01, 0.08)).toFixed(1)} dB`);
  assert.ok(nul < img - 6, `no null at 8.86 kHz: ${(nul - main).toFixed(1)} vs the image ${(img - main).toFixed(1)} dB`);
  assert.ok(img - main > -22 && img - main < -8, `the image lobe is ${(img - main).toFixed(1)} dB, want about -13`);
  assert.ok(rms(0.2, 0.3) < rms(0.01, 0.08) - 40, "the clap is not gated");
});

// 120 BPM, a bar is 2 s, all A4 but the last: a note held 2 s in bar 1, a 16th in bar 2, vel 1 in bar 3, panned left in bar 4; then a low C and a high C held in bars 5 and 6
test("chippiano: a 25% hammer into a 50% body, fades while held, 16ths are plucked and stop, vel is loudness, pan works", { skip, timeout: 120_000 }, async (t) => {
  const bar = 384, w = await render({
    format: "agentloops/1", name: "Chippiano", clock: { bpm: 120 }, mix: { master: "none" }, channels: [{ id: "k", name: "k", sound: "chippiano" }],
    patterns: [{ id: "p", lengthSteps: 96, notes: { k: [{ start: 0, len: bar, key: 69 }, { start: bar, len: 24, key: 69 }, { start: 2 * bar, len: bar, key: 69, vel: 1 }, { start: 3 * bar, len: bar, key: 69, pan: -0.6 }, { start: 4 * bar, len: bar, key: 36 }, { start: 5 * bar, len: bar, key: 108 }] } }],
    arrangements: [{ id: "a", clips: [{ ref: "p", start: "1:01" }] }],
  });
  const h2 = (from: number, len: number) => level(w, hz(69) * 2, from, len) - level(w, hz(69), from, len);
  const last = (at: number) => { let i = Math.round((at + 2) * w.rate) - 1; while (i > at * w.rate && Math.abs(w.l[i]) < 0.0005) i--; return i / w.rate - at; };
  const rms = (x: Float32Array, a: number, b: number) => { let s = 0; for (let i = Math.round(a * w.rate); i < b * w.rate; i++) s += x[i] ** 2; return 10 * Math.log10(s / ((b - a) * w.rate) + 1e-20); };
  const hammer = h2(0, 0.031), body = h2(0.1, 0.1), held = last(0), short = last(2), vel = rms(w.l, 4, 4.5) - rms(w.l, 0, 0.5), side = rms(w.l, 6, 6.5) - rms(w.r, 6, 6.5);
  t.diagnostic(`harmonic 2: hammer ${hammer.toFixed(1)} dB, body ${body.toFixed(1)} dB; last sound: held ${(held * 1e3).toFixed(0)} ms (key 36 ${(last(8) * 1e3).toFixed(0)}, key 108 ${(last(10) * 1e3).toFixed(0)}), 16th ${(short * 1e3).toFixed(0)} ms; vel 1 ${vel.toFixed(1)} dB over 0.5; pan -0.6: left ${side.toFixed(1)} dB over right`);
  assert.ok(hammer > -8, `the hammer is not a 25% pulse: ${hammer}`); assert.ok(body < -40, `the body is not a 50% pulse: ${body}`);
  assert.ok(held > 0.7 && held < 0.95, `a held note fades out in ${held} s`); assert.ok(short < 0.17, `a 16th rings for ${short} s`);
  assert.ok(vel > 3 && vel < 4, `vel 1 is ${vel} dB over 0.5`); assert.ok(side > 6, `pan -0.6 is ${side} dB`);
});
