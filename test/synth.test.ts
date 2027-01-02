// The `synth` sound (a channel's own patch) and a kick from a `sample` channel driving `duckBy`. Validation runs in Node, the render in headless Chromium.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { which } from "../src/export.ts";
import { validate } from "../src/project.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const skip = which("chromium", "chromium-browser", "google-chrome", "google-chrome-stable") ? false : "chromium is not installed";
const song = (channels: any[], notes: any = {}) => ({ format: "agentloops/1", name: "Synth", clock: { bpm: 120 }, mix: { master: "none" }, channels, patterns: [{ id: "p", lengthSteps: 128, notes }], arrangements: [{ id: "a", clips: [{ ref: "p", start: "1:01" }] }] });
const ch = (id: string, extra: any) => ({ id, name: id, sound: "synth", ...extra });

test("validator: a synth patch has known fields in range, on a synth channel", () => {
  const v = (synth: any, extra: any = {}) => validate(song([ch("s", { synth, ...extra })]));
  assert.deepEqual(v({ osc: [{ wave: "saw", semi: -12, gain: 0.5, voices: 7, detune: 20, width: 1 }, { wave: "noise" }], drive: 0.4, filter: { f: 900, q: 2, env: 3, attack: 0.03, decay: 0.1, slope: 24 }, env: { a: 0, d: 0.2, s: 0, r: 0.1 } }), []);
  assert.deepEqual(validate(song([ch("s", {})])), [], "the patch is optional");
  for (const [bad, path] of [[{ cutoff: 1 }, "/cutoff"], [{ osc: [] }, "/osc"], [{ osc: [{ wave: "ramp" }] }, "/osc/0/wave"], [{ osc: [{ voices: 2.5 }] }, "/osc/0/voices"], [{ filter: { slope: 18 } }, "/filter/slope"], [{ filter: { attack: -1 } }, "/filter/attack"], [{ env: { s: 2 } }, "/env/s"], [{ drive: 3 }, "/drive"], [{ level: 21 }, "/level"]] as const)
    assert.ok(v(bad).some((e) => e.path === `/channels/0/synth${path}` && e.fix), JSON.stringify(bad));
  assert.match(v({}, { sound: "saw" })[0].message, /only works with "sound": "synth"/);
});

test("validator: duckBy may name a sample channel, still not a melodic one", () => {
  const v = (sound: string, extra: any = {}) => validate(song([{ id: "k", name: "k", sound, ...extra }, ch("s", { mix: { duckBy: "k" } })])).filter((e) => e.path.endsWith("duckBy"));
  assert.deepEqual(v("sample", { samples: { "36": "k.wav" } }), []); assert.equal(v("piano").length, 1);
});

// 120 BPM: a bar is 2 s. Bar 1: a centred sine patch. Bar 2: seven wide saws. Bar 3: the same saw, filtered to 300 Hz. Bar 4: vel 1. Bar 5: a held sine, ducked by a silent sample kick on beat 3.
// Bar 7: a sine that decays to half, released at 92% of a 1 s note: it must fade, not jump. Bar 8: a saw whose filter swells open over 0.3 s
test("synth: pitch and layers, unison width, filter, vel, and a sample kick ducks it", { skip, timeout: 120_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "alp-synth-test-")), file = join(dir, "song.alp.json"), hush = Buffer.alloc(44 + 2000);
  hush.write("RIFF", 0); hush.writeUInt32LE(2036, 4); hush.write("WAVEfmt ", 8); hush.writeUInt32LE(16, 16); hush.writeUInt16LE(1, 20); hush.writeUInt16LE(1, 22); hush.writeUInt32LE(44100, 24); hush.writeUInt32LE(88200, 28); hush.writeUInt16LE(2, 32); hush.writeUInt16LE(16, 34); hush.write("data", 36); hush.writeUInt32LE(2000, 40);
  writeFileSync(join(dir, "k.wav"), hush);
  const env = { a: 0.002, s: 1, r: 0.02 }, sine = { osc: [{ wave: "sine", semi: 12 }], env }, n = (bar: number, o: any = {}) => [{ start: `${bar}:01`, len: 384, key: 57, ...o }];
  writeFileSync(file, JSON.stringify(song([ch("sine", { synth: sine }), ch("wide", { synth: { osc: [{ voices: 7, detune: 20, width: 1 }], env } }), ch("dark", { synth: { filter: { f: 300, slope: 24 }, env } }), ch("saw", { synth: { env } }), ch("loud", { synth: sine }), ch("held", { synth: sine, mix: { duck: 1, duckBy: "k" } }), { id: "k", name: "k", sound: "sample", samples: { "36": "k.wav" } }, ch("fall", { synth: { ...sine, env: { a: 0.002, d: 0.2, s: 0.5, r: 0.1 } } }), ch("brass", { synth: { filter: { f: 300, env: 4, attack: 0.3, decay: 0.3, slope: 24 }, env } })],
    { sine: n(1), wide: n(2), dark: n(3), loud: n(4, { vel: 1 }), held: n(5), k: [{ start: "5:09", key: 36 }], saw: n(6), fall: n(7, { len: 192 }), brass: n(8) })));
  const client = new Client({ name: "claude-code", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", join(root, "src/cli.ts"), "mcp", "--project", file, "--scope", "edit"] }));
  try {
    const res: any = await client.callTool({ name: "audio_export", arguments: { file: "a.wav" } }); assert.ok(!res.isError, res.content[0].text);
    const b = readFileSync(JSON.parse(res.content[0].text).file), at = (s: number, c: number) => b.readInt16LE(44 + Math.round(s * 44100) * 4 + c * 2) / 32768;
    const rms = (a: number, z: number, f = (i: number) => at(i, 0)) => { let s = 0, k = 0; for (let i = a; i < z; i += 1 / 44100, k++) s += f(i) ** 2; return Math.sqrt(s / k); };
    let up = 0; for (let i = 0.2; i < 1.2; i += 1 / 44100) if (at(i, 0) < 0 && at(i + 1 / 44100, 0) >= 0) up++;
    const side = (a: number) => rms(a, a + 1, (i) => at(i, 0) - at(i, 1)) / rms(a, a + 1, (i) => at(i, 0) + at(i, 1)), edge = (a: number) => rms(a, a + 1, (i) => at(i, 0) - at(i - 1 / 44100, 0)) / rms(a, a + 1);
    const duck = rms(9.005 + 0.012, 9.04) / rms(8.3, 8.8);
    let jump = 0; for (let i = 12.5; i < 13.2; i += 1 / 44100) jump = Math.max(jump, Math.abs(at(i, 0) - at(i - 1 / 44100, 0)));
    const tr = (a: number, z: number) => rms(a, z, (i) => at(i, 0) - at(i - 1 / 44100, 0)) / rms(a, z), start = tr(14.02, 14.05), open = tr(14.27, 14.33), shut = tr(15, 15.5);
    assert.ok(start < open * 0.5 && shut < open * 0.5, `the filter swells open, then falls: ${[start, open, shut].map((x) => x.toFixed(3))}`);
    const held = rms(12.7, 12.9), fade = rms(12.925, 12.945) / held;
    assert.ok(jump < held * 0.1, `no click at the release: a step of ${jump.toFixed(4)} on a level of ${held.toFixed(4)}`); // a 440 Hz sine's own steepest step is 0.09 of its rms
    assert.ok(fade > 0.1 && fade < 0.9, `the release fades: ${fade.toFixed(2)}`);
    t.diagnostic(`sine ${up} Hz, side/mid: sine ${side(0.3).toFixed(4)} wide ${side(2.3).toFixed(2)}, treble: dark ${edge(4.3).toFixed(3)} saw ${edge(10.3).toFixed(3)}, vel 1 / 0.5 ${(rms(6.3, 7.3) / rms(0.3, 1.3)).toFixed(2)}, ducked to ${duck.toFixed(3)}`);
    assert.ok(Math.abs(up - 440) <= 1, `key 57 an octave up is 440 Hz: ${up}`);
    assert.ok(side(0.3) < 0.001, "one voice is mono"); assert.ok(side(2.3) > 0.2, "unison is wide");
    assert.ok(edge(4.3) < edge(10.3) * 0.5, "the filter takes the treble off");
    assert.ok(Math.abs(rms(6.3, 7.3) / rms(0.3, 1.3) - 2) < 0.05, "vel 1 is twice vel 0.5");
    assert.ok(duck < 0.1, `the sample kick ducks it: ${duck}`);
  } finally { await client.close(); }
});
