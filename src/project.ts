import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chart, clash, followNotes, PARTS } from "./chords.ts";
import { checkExpr } from "./expr.ts";
import { AsyncFunction } from "./generators.ts";

export const BAR = 384; // ticks per bar
export const STEP = 24; // ticks per step
// ponytail: only `clock.bpm` is read (the studio's playback pace); 4 beats x 4 steps x 96 ppq is hardwired. Derive from project.clock if other grids are needed.

/** docs/manual.md is the single source for the MCP resource, the Claude Code skill and AGENTS.md. */
const doc = (f: string) => readFileSync(new URL(`../docs/${f}`, import.meta.url), "utf8");
export const MANUAL = doc("manual.md");
/** The manual's reference files, which it links by file name */
export const REFS: Record<string, string> = Object.fromEntries(["sounds.md", "genres.md", "pipelines.md"].map((f) => [f, doc(f)]));
/** `text` with its links to the reference files pointing into `dir` (a folder path ending in "/", or a URI prefix) */
export const linkRefs = (text: string, dir: string) => text.replace(/\]\((sounds|genres|pipelines)\.md\)/g, `](${dir}$1.md)`);

export type Err = { path: string; message: string; fix: string };

export function loadProject(file: string) {
  const path = resolve(file);
  return { p: JSON.parse(readFileSync(path, "utf8")), dir: dirname(path), path };
}

/** tick count or "bar:step[:tick]" (1-based) -> ticks, or null if invalid */
export function pos(v: any): number | null {
  if (Number.isInteger(v) && v >= 0) return v;
  const m = typeof v === "string" && /^(\d+):(\d+)(?::(\d+))?$/.exec(v);
  if (!m) return null;
  const bar = +m[1], step = +m[2], tick = +(m[3] ?? 0);
  if (bar < 1 || step < 1 || step > BAR / STEP || tick >= STEP) return null;
  return (bar - 1) * BAR + (step - 1) * STEP + tick;
}

/** A minimal valid project (one script channel, one pattern, one arrangement): runs with no API key. */
export const starter = (name = "My Song") => ({
  format: "agentloops/1", name, seed: 1, budgets: { runUsd: 1 },
  channels: [{
    id: "hello", name: "Hello", generator: { plugin: "script", params: { code: "return `Hello from ${ctx.note.name}!`;" } },
    keymap: [{ key: 60, name: "Greet", template: "Say hello" }], inputs: [], context: "fresh", output: "master",
  }],
  patterns: [{ id: "intro", name: "Intro", lengthSteps: 16, notes: { hello: [{ start: "1:01", len: 96, key: 60 }] } }],
  arrangements: [{ id: "main", name: "Main", tracks: [{ name: "Main" }], clips: [{ type: "pattern", ref: "intro", track: 0, start: "1:01" }] }],
  mixer: { buses: [] },
});

export const patLen = (pat: any) => (pat.lengthSteps ?? 16) * STEP;
const GENS = ["script", "llm.agent", "harness"];
/** What a channel without a `generator` runs: an instrument channel just passes its note text on (free, cached like any script) */
export const INSTRUMENT_GEN = { plugin: "script", params: { code: "return ctx.note.text ?? '';" } };
/** FL's pitch names: 60 is C5, 69 is A5 */
export const pitchName = (k: number) => ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][k % 12] + Math.floor(k / 12);
const PROCS = ["fx.gate", "fx.validator", "fx.formatter", "fx.limiter"];
// channel `sound` (sonification instrument); keep in sync with SOUNDS in ui/sound.ts
export const SOUNDS = ["auto", "triangle", "sine", "square", "saw", "supersaw", "sub", "chip", "pulse12", "pulse25", "pulse50", "pluck", "bell", "drums", "piano", "chippiano", "sax", "trumpet", "trombone", "epiano", "organ", "upright", "vibes", "brushes", "eguitar", "distguitar", "ebass", "rock", "guitar", "pad", "noise", "strings", "violin", "harp", "glock", "timpani", "choir", "reese", "acid", "wobble", "808", "brass", "flute", "marimba", "heavy", "crunch", "chug", "clean", "pizz", "chop", "growl", "finger", "slap", "ooh", "shout", "synorgan", "whistle", "synchoir", "accordion", "edm", "chipkit", "sample", "synth"];
export const WAVES = ["saw", "square", "pulse25", "pulse12", "triangle", "sine", "noise"]; // a `synth` layer's `wave`; keep in sync with synth() in ui/sound.ts
export const AUDIO_TYPES: Record<string, string> = { ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac", ".mp3": "audio/mpeg" }; // the files a `sample` channel plays
/** why `f` can't be a `sample` file (a relative path inside the song's folder: forward slashes, no . or .. segments, an audio extension), or undefined. Pure: whether the file exists is the export's business */
export function badSamplePath(f: any) {
  if (typeof f !== "string" || !f) return "must be a path string";
  if (f.includes("\\") || f.includes("\0")) return "use forward slashes";
  if (f.startsWith("/") || /^[a-z]:/i.test(f)) return "must be relative to the song's folder, not absolute";
  if (f.split("/").some((x) => x === "" || x === "." || x === "..")) return 'must stay inside the song\'s folder (no "..", ".", or empty parts)';
  if (!(f.slice(f.lastIndexOf(".")).toLowerCase() in AUDIO_TYPES)) return `must end in ${Object.keys(AUDIO_TYPES).join(", ")}`;
}
export const KITS = ["drums", "brushes", "rock", "edm", "chipkit"], KICKS = [...KITS, "sample"], UNPITCHED = [...KITS, "noise", "shout", "sample"], MASTERS = ["limiter", "compressor", "none"]; // the drum kits (their kick ducks), and the song's master stages (ui/sound.ts master())
const ptr = (...parts: (string | number)[]) =>
  parts.map((x) => "/" + String(x).replace(/~/g, "~0").replace(/\//g, "~1")).join("");

export function validate(p: any): Err[] {
  const errs: Err[] = [];
  const err = (path: string, message: string, fix: string) => errs.push({ path, message, fix });
  const expr = (src: any, path: string) => {
    const m = typeof src === "string" ? checkExpr(src) : "expected a string";
    if (m) err(path, `Unparseable expression: ${m}`, "Write a valid CEL expression, e.g. loop.index > 0 or bus('review').last.json.approved");
  };
  if (p.format != null && p.format !== "agentloops/1") err("/format", `Unknown format ${JSON.stringify(p.format)}`, 'Set "format": "agentloops/1"');
  const channels: any[] = p.channels ?? [], buses: any[] = p.mixer?.buses ?? [], pats: any[] = p.patterns ?? [], arrs: any[] = p.arrangements ?? [];
  if (p.clock?.bpm != null && !(typeof p.clock.bpm === "number" && p.clock.bpm >= 10 && p.clock.bpm <= 999)) err("/clock/bpm", "bpm must be a number from 10 to 999", "Use e.g. 120");
  if (p.budgets?.runUsd != null && !(p.budgets.runUsd > 0)) err("/budgets/runUsd", "runUsd must be a positive number", "Use e.g. 5");

  // project-level tool servers (MCP over stdio); channels allow-list them by name
  const servers: Record<string, any> = p.tools ?? {};
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) err("/tools", "tools must be an object of servers", 'e.g. {"web": {"mcp": {"command": "npx", "args": ["-y", "some-mcp"]}}}');
  else for (const [name, s] of Object.entries<any>(servers)) {
    const sp = (...k: string[]) => ptr("tools", name, ...k);
    if (!/^[\w-]+$/.test(name)) err(sp(), `Bad tool server name '${name}'`, "Use letters, digits, _ or - (no dots: '<server>.<tool>' splits on the first dot)");
    const m = s?.mcp;
    if (typeof m?.command !== "string") err(sp("mcp", "command"), "A tool server needs mcp.command (stdio only for now)", 'e.g. {"mcp": {"command": "npx", "args": ["-y", "some-mcp"]}}');
    else if (m.args != null && !(Array.isArray(m.args) && m.args.every((a: any) => typeof a === "string"))) err(sp("mcp", "args"), "mcp.args must be an array of strings", 'e.g. ["-y", "some-mcp"]');
    else if (m.env != null && (typeof m.env !== "object" || Array.isArray(m.env) || Object.values(m.env).some((x) => typeof x !== "string"))) err(sp("mcp", "env"), "mcp.env must be an object of strings", 'e.g. {"TOKEN": "..."}');
  }

  const busIds = new Set(["master"]);
  buses.forEach((b, i) => {
    if (typeof b.id !== "string") return err(ptr("mixer", "buses", i, "id"), "Bus needs a string id", "Add an id");
    if (b.id === "master") return err(ptr("mixer", "buses", i, "id"), "master is implicit", "Remove this bus and configure mixer.master instead");
    if (busIds.has(b.id)) err(ptr("mixer", "buses", i, "id"), `Duplicate bus id '${b.id}'`, "Give each bus a unique id");
    busIds.add(b.id);
  });

  const chById = new Map<string, any>();
  channels.forEach((c, i) => {
    const at = (...k: (string | number)[]) => ptr("channels", i, ...k);
    if (typeof c.id !== "string") return err(at("id"), "Channel needs a string id", "Add an id");
    if (chById.has(c.id)) err(at("id"), `Duplicate channel id '${c.id}'`, "Give each channel a unique id");
    chById.set(c.id, c);
    const g = c.generator;
    if (g != null && !GENS.includes(g.plugin)) err(at("generator", "plugin"), `Unknown generator plugin ${JSON.stringify(g?.plugin)}`, `Use one of: ${GENS.join(", ")}`);
    if (g?.plugin === "script") {
      if (typeof g.params?.code !== "string") err(at("generator", "params", "code"), "script generator needs params.code", "Add an async function body as a string");
      else try { new AsyncFunction("ctx", g.params.code); } catch (e: any) { err(at("generator", "params", "code"), `script has a syntax error: ${e.message}`, "Fix the JavaScript"); }
    }
    if (g?.params?.tools != null) {
      const ts = g.params.tools;
      if (!Array.isArray(ts)) err(at("generator", "params", "tools"), "tools must be an array of allow-list entries", 'e.g. ["web", "files.read_file"]');
      else if (ts.length && g.plugin !== "llm.agent") err(at("generator", "params", "tools"), `${g.plugin} generators do not use tools`, "Remove tools or use llm.agent");
      else ts.forEach((ref: any, j: number) => {
        const tp = at("generator", "params", "tools", j), [srv, ...rest] = typeof ref === "string" ? ref.split(".") : [];
        if (typeof ref !== "string" || !srv || (rest.length && !rest.join("."))) err(tp, `Bad tool reference ${JSON.stringify(ref)}`, 'Use "<server>" or "<server>.<tool>"');
        else if (!(srv in servers)) err(tp, `Unknown tool server '${srv}'`, `Define it under the project-level "tools" (${Object.keys(servers).join(", ") || "none defined yet"})`);
      });
    }
    if (g?.plugin === "harness") {
      if (g.params?.instructions != null && typeof g.params.instructions !== "string") err(at("generator", "params", "instructions"), "instructions must be a string", "A role or system text shown to the harness");
      if (g.params?.timeoutMs != null && !(g.params.timeoutMs > 0)) err(at("generator", "params", "timeoutMs"), "timeoutMs must be a positive number", "Use e.g. 1800000 (30 minutes)");
    }
    if (g?.params?.maxTurns != null && !(Number.isInteger(g.params.maxTurns) && g.params.maxTurns > 0)) err(at("generator", "params", "maxTurns"), "maxTurns must be a positive integer", "Use e.g. 10");
    (c.keymap ?? []).forEach((k: any, j: number) => {
      if (!Number.isInteger(k.key)) err(at("keymap", j, "key"), "Instruction key must be an integer", "Use 60 for the default key");
    });
    (c.inputs ?? []).forEach((inp: any, j: number) => {
      if (!busIds.has(inp.bus)) err(at("inputs", j, "bus"), `Unknown input bus '${inp.bus}'`, `Use one of: ${[...busIds].join(", ")}`);
      const w = inp.window ?? "last";
      if (!["last", "pass", "run"].includes(w) && !(w?.lastN > 0)) err(at("inputs", j, "window"), `Bad window ${JSON.stringify(w)}`, 'Use "last", "pass", "run" or {"lastN": n}');
      if (inp.select != null && !["final", "all"].includes(inp.select)) err(at("inputs", j, "select"), `Bad select ${JSON.stringify(inp.select)}`, 'Use "final" or "all"');
    });
    if (c.output != null && !busIds.has(c.output)) err(at("output"), `Unknown output bus '${c.output}'`, `Use one of: ${[...busIds].join(", ")} (or omit for master)`);
    for (const k of ["mute", "solo"]) if (c[k] != null && typeof c[k] !== "boolean") err(at(k), `${k} must be true or false`, `Use "${k}": true, or remove it`);
    if (c.sound != null && !SOUNDS.includes(c.sound)) err(at("sound"), `unknown sound "${c.sound}"`, `Use one of: ${SOUNDS.join(", ")}`);
    if (c.sound === "sample" || c.samples != null) {
      const sm = c.samples, eg = '"samples": {"60": "sfx/riser.wav"}';
      if (c.sound !== "sample") err(at("samples"), `samples only work with "sound": "sample" (this channel's sound is ${JSON.stringify(c.sound ?? "auto")})`, `Set "sound": "sample", or remove samples`);
      else if (!sm || typeof sm !== "object" || Array.isArray(sm) || !Object.keys(sm).length) err(at("samples"), "a sample channel needs samples: MIDI key -> file", `Add e.g. ${eg}`);
      else for (const [k, f] of Object.entries(sm)) {
        if (!(/^\d+$/.test(k) && +k <= 127 && String(+k) === k)) err(at("samples", k), `bad key ${JSON.stringify(k)}: a MIDI key is a whole number from 0 to 127`, `Use e.g. ${eg}`);
        const bad = badSamplePath(f);
        if (bad) err(at("samples", k), `bad sample file ${JSON.stringify(f)}: ${bad}`, `Use a path like "sfx/riser.wav" in the song's folder`);
      }
    }
    if (c.gate != null) {
      if (typeof c.gate !== "boolean") err(at("gate"), "gate must be true or false", 'Use "gate": true, or remove it');
      else if (c.sound !== "sample") err(at("gate"), `gate only works with "sound": "sample" (this channel's sound is ${JSON.stringify(c.sound ?? "auto")})`, "Remove gate: every other sound decides by itself how a note ends");
    }
    if (c.gain != null && !(typeof c.gain === "number" && c.gain >= 0 && c.gain <= 1)) err(at("gain"), "gain must be a number from 0 to 1", 'Use e.g. "gain": 0.8');
    if (c.polyphony != null && !(Number.isInteger(c.polyphony) && c.polyphony > 0)) err(at("polyphony"), "polyphony must be a positive integer", "Use e.g. 4");
    if (c.retries != null && !(Number.isInteger(c.retries) && c.retries >= 0)) err(at("retries"), "retries must be an integer >= 0", "Use e.g. 1");
    if (c.onFail != null && !["stop", "skip"].includes(c.onFail)) err(at("onFail"), `onFail ${JSON.stringify(c.onFail)} is not supported yet`, 'Use "stop" or "skip"');
    if (c.context != null && !["fresh", "persistent", "per-pattern"].includes(c.context)) err(at("context"), `Bad context ${JSON.stringify(c.context)}`, 'Use "fresh", "persistent" or "per-pattern"');
  });
  channels.forEach((c, i) => c?.synth != null && synthPatch(c, (...k) => ptr("channels", i, "synth", ...k)));
  channels.forEach((c, i) => c?.mix != null && mixChannel(c.mix, (...k) => ptr("channels", i, "mix", ...k))); // after the loop: duckBy may name a later channel
  // the audio mix (ui/sound.ts): a channel's `mix`, and the song's `mix` (master stage, shared delay). Not `mixer`, which routes the agents' frames
  function range(path: string, v: any, lo: number, hi: number, eg: string) {
    if (v != null && !(typeof v === "number" && v >= lo && v <= hi)) err(path, `${path.split("/").pop()} must be a number from ${lo} to ${hi}`, `Use e.g. ${eg}`);
  }
  function only(o: any, path: string, keys: string[], eg: string) { // an object with known keys only, so a typo is an error and not a silent no-op
    if (!o || typeof o !== "object" || Array.isArray(o)) { err(path, `${path.split("/").pop()} must be an object`, `e.g. ${eg}`); return false; }
    for (const k of Object.keys(o)) if (!keys.includes(k)) err(`${path}${ptr(k)}`, `Unknown setting "${k}"`, `Use ${keys.join(", ")}`);
    return true;
  }
  function synthPatch(c: any, at: (...k: (string | number)[]) => string) { // ui/sound.ts synth()
    const s = c.synth, eg = '{"osc": [{"wave": "saw", "voices": 5, "detune": 15}], "filter": {"f": 1800, "env": 2, "decay": 0.2}, "env": {"a": 0.005, "d": 0.3, "s": 0.6, "r": 0.1}}';
    if (c.sound !== "synth") return err(at(), `synth only works with "sound": "synth" (this channel's sound is ${JSON.stringify(c.sound ?? "auto")})`, 'Set "sound": "synth", or remove synth');
    if (!only(s, at(), ["osc", "drive", "filter", "env", "level"], eg)) return;
    range(at("drive"), s.drive, 0, 1, "0.3"); range(at("level"), s.level, 0, 20, "1 (as is) or 2 (6 dB up, for a patch that mix.eq thins)");
    if (s.osc != null && !(Array.isArray(s.osc) && s.osc.length >= 1 && s.osc.length <= 4)) err(at("osc"), "osc must be an array of 1 to 4 layers", 'e.g. [{"wave": "saw"}, {"wave": "sine", "semi": -12, "gain": 0.5}]');
    else (s.osc ?? []).forEach((l: any, j: number) => {
      if (!only(l, at("osc", j), ["wave", "semi", "gain", "voices", "detune", "width"], '{"wave": "saw", "semi": 12, "gain": 0.5}')) return;
      if (l.wave != null && !WAVES.includes(l.wave)) err(at("osc", j, "wave"), `Unknown wave ${JSON.stringify(l.wave)}`, `Use ${WAVES.join(", ")}`);
      range(at("osc", j, "semi"), l.semi, -36, 36, "12 (an octave up)"); range(at("osc", j, "gain"), l.gain, 0, 1, "0.5");
      if (l.voices != null && !(Number.isInteger(l.voices) && l.voices >= 1 && l.voices <= 9)) err(at("osc", j, "voices"), "voices must be a whole number from 1 to 9", "Use e.g. 5");
      range(at("osc", j, "detune"), l.detune, 0, 100, "15 (cents to each side)"); range(at("osc", j, "width"), l.width, 0, 1, "0.7");
    });
    if (s.filter != null && only(s.filter, at("filter"), ["f", "q", "env", "attack", "decay", "slope"], '{"f": 1800, "env": 2, "decay": 0.2}')) {
      range(at("filter", "f"), s.filter.f, 20, 20000, "1800 (Hz)"); range(at("filter", "q"), s.filter.q, 0.1, 20, "0.7 (flat) to 8 (squelch)");
      range(at("filter", "env"), s.filter.env, 0, 8, "2 (octaves above f at the attack)"); range(at("filter", "attack"), s.filter.attack, 0, 10, "0.03 (s; brass)"); range(at("filter", "decay"), s.filter.decay, 0.005, 10, "0.2 (s)");
      if (s.filter.slope != null && ![12, 24].includes(s.filter.slope)) err(at("filter", "slope"), "slope must be 12 or 24 (dB per octave)", "Use 12 or 24");
    }
    if (s.env != null && only(s.env, at("env"), ["a", "d", "s", "r"], '{"a": 0.005, "d": 0.3, "s": 0.6, "r": 0.1}')) {
      for (const k of ["a", "d", "r"]) range(at("env", k), s.env[k], 0, 10, "0.1 (s)");
      range(at("env", "s"), s.env.s, 0, 1, "0.7");
    }
  }
  function mixChannel(m: any, at: (...k: (string | number)[]) => string) {
    if (!only(m, at(), ["pan", "eq", "comp", "reverb", "delay", "duck", "duckBy"], '{"pan": -0.3, "reverb": 0.2}')) return;
    range(at("pan"), m.pan, -1, 1, "-0.3 (left) or 0.3 (right)");
    for (const k of ["reverb", "delay", "duck"]) range(at(k), m[k], 0, 1, k === "duck" ? "0.7 (the default for pumped sounds)" : "0.2");
    if (m.duckBy != null) {
      const d = chById.get(m.duckBy);
      if (!d) err(at("duckBy"), `Unknown channel '${m.duckBy}'`, `Name a drums channel: ${channels.filter((x) => KICKS.includes(x.sound)).map((x) => x.id).join(", ") || "none yet"}`);
      else if (!KICKS.includes(d.sound)) err(at("duckBy"), `Channel '${m.duckBy}' is not a drum kit, so it has no kick`, `Name a channel whose sound is ${KICKS.join(", ")} (a sample channel's kick is its key 35 or 36)`);
    }
    if (m.eq != null && only(m.eq, at("eq"), ["highpass", "lowpass", "bands"], '{"highpass": 120, "bands": [{"f": 350, "q": 1, "db": -3}]}')) {
      range(at("eq", "highpass"), m.eq.highpass, 20, 20000, "120");
      range(at("eq", "lowpass"), m.eq.lowpass, 20, 20000, "9000");
      if (m.eq.highpass < 20000 && m.eq.lowpass >= 20 && m.eq.highpass >= m.eq.lowpass) err(at("eq", "lowpass"), "lowpass must be above highpass, or nothing passes", "Raise lowpass or lower highpass");
      const bs = m.eq.bands;
      if (bs != null && !(Array.isArray(bs) && bs.length <= 8)) err(at("eq", "bands"), "bands must be an array of at most 8 bands", 'e.g. [{"f": 350, "q": 1, "db": -3}]');
      else (bs ?? []).forEach((b: any, j: number) => {
        if (!only(b, at("eq", "bands", j), ["f", "q", "db"], '{"f": 350, "q": 1, "db": -3}')) return;
        if (b.f == null || b.db == null) err(at("eq", "bands", j), "A band needs f (Hz) and db", '{"f": 350, "q": 1, "db": -3}');
        range(at("eq", "bands", j, "f"), b.f, 20, 20000, "350");
        range(at("eq", "bands", j, "q"), b.q, 0.1, 30, "1 (wide) to 8 (narrow)");
        range(at("eq", "bands", j, "db"), b.db, -24, 24, "-3 (cut) or 3 (boost)");
      });
    }
    if (m.comp != null && only(m.comp, at("comp"), ["threshold", "ratio", "knee", "attack", "release"], '{"threshold": -18, "ratio": 3}')) {
      range(at("comp", "threshold"), m.comp.threshold, -60, 0, "-18 (dB)");
      range(at("comp", "ratio"), m.comp.ratio, 1, 20, "3");
      range(at("comp", "knee"), m.comp.knee, 0, 40, "6 (dB)");
      range(at("comp", "attack"), m.comp.attack, 0, 1, "0.01 (s)");
      range(at("comp", "release"), m.comp.release, 0, 1, "0.15 (s)");
    }
  }
  if (p.mix != null && only(p.mix, "/mix", ["master", "delay"], '{"master": "limiter", "delay": {"time": 3, "feedback": 0.35}}')) {
    if (p.mix.master != null && !MASTERS.includes(p.mix.master)) err("/mix/master", `Unknown master ${JSON.stringify(p.mix.master)}`, `Use ${MASTERS.map((x) => `"${x}"`).join(", ")} ("compressor" brings back the old master compressor)`);
    if (p.mix.delay != null && only(p.mix.delay, "/mix/delay", ["time", "feedback"], '{"time": 3, "feedback": 0.35}')) {
      range("/mix/delay/time", p.mix.delay.time, 0.25, 16, "3 (steps: a dotted 8th)");
      range("/mix/delay/feedback", p.mix.delay.feedback, 0, 0.95, "0.35");
    }
  }

  // buses: slots, sends, cycles
  const edges = new Map<string, { to: string; path: string }[]>();
  const allBuses = [...buses.map((b, i) => ({ b, at: (...k: (string | number)[]) => ptr("mixer", "buses", i, ...k) })),
    { b: { id: "master", ...(p.mixer?.master ?? {}) }, at: (...k: (string | number)[]) => ptr("mixer", "master", ...k) }];
  for (const { b, at } of allBuses) {
    if (b.join != null && !["aligned", "stream"].includes(b.join)) err(at("join"), `Bad join ${JSON.stringify(b.join)}`, 'Use "aligned" or "stream"');
    (b.slots ?? []).forEach((s: any, j: number) => {
      const sp = (...k: (string | number)[]) => at("slots", j, ...k);
      if (!PROCS.includes(s.plugin)) return err(sp("plugin"), `Unknown or unsupported processor ${JSON.stringify(s.plugin)}`, `Use one of: ${PROCS.join(", ")}`);
      const q = s.params ?? {};
      if (s.plugin === "fx.gate") {
        expr(q.condition, sp("params", "condition"));
        if (q.hold != null && !["none", "pass"].includes(q.hold)) err(sp("params", "hold"), `Bad hold ${JSON.stringify(q.hold)}`, 'Use "none" or "pass"');
      }
      if (s.plugin === "fx.validator" && q.onFail != null && !["drop", "error", "retry"].includes(q.onFail)) err(sp("params", "onFail"), `Bad onFail ${JSON.stringify(q.onFail)}`, 'Use "drop", "error" or "retry"');
      if (s.plugin === "fx.formatter" && typeof q.template !== "string") err(sp("params", "template"), "Formatter needs a template string", 'e.g. "{{frame.text}}"');
      if (s.plugin === "fx.limiter") {
        if (!(q.ceiling > 0)) err(sp("params", "ceiling"), "Limiter needs a positive ceiling", "e.g. 1000");
        if (q.unit != null && !["usd", "tokens"].includes(q.unit)) err(sp("params", "unit"), `Bad unit ${JSON.stringify(q.unit)}`, 'Use "usd" or "tokens"');
        if (q.action != null && !["block", "stop"].includes(q.action)) err(sp("params", "action"), `Bad action ${JSON.stringify(q.action)}`, 'Use "block" or "stop"');
      }
    });
    (b.sends ?? []).forEach((s: any, j: number) => {
      const sp = (...k: (string | number)[]) => at("sends", j, ...k);
      if (!busIds.has(s.to)) return err(sp("to"), `Unknown send target '${s.to}'`, `Use one of: ${[...busIds].join(", ")}`);
      if (s.mode === "summary") err(sp("mode"), "summary sends need the Compressor, which is not supported yet", 'Use "all" or "final"');
      else if (!["all", "final", "sidechain"].includes(s.mode)) err(sp("mode"), `Bad send mode ${JSON.stringify(s.mode)}`, 'Use "all", "final" or "sidechain"');
      edges.set(b.id, [...(edges.get(b.id) ?? []), { to: s.to, path: sp() }]);
    });
  }
  // cycle detection (DFS colouring); report each back edge
  const colour = new Map<string, 1 | 2>(), stack: string[] = [];
  const dfs = (id: string) => {
    colour.set(id, 1); stack.push(id);
    for (const e of edges.get(id) ?? []) {
      if (colour.get(e.to) === 1) {
        const cyc = [...stack.slice(stack.indexOf(e.to)), e.to].join(" -> ");
        err(e.path, `Bus send cycle: ${cyc}`, "Remove this send or route it forward; bus-to-bus routing must be acyclic");
      } else if (!colour.has(e.to)) dfs(e.to);
    }
    stack.pop(); colour.set(id, 2);
  };
  for (const id of busIds) if (!colour.has(id)) dfs(id);

  // patterns
  const patById = new Map<string, any>();
  pats.forEach((pat, i) => {
    const at = (...k: (string | number)[]) => ptr("patterns", i, ...k);
    if (typeof pat.id !== "string") return err(at("id"), "Pattern needs a string id", "Add an id");
    if (patById.has(pat.id)) err(at("id"), `Duplicate pattern id '${pat.id}'`, "Give each pattern a unique id");
    patById.set(pat.id, pat);
    if (pat.loop) {
      if (!(Number.isInteger(pat.loop.max) && pat.loop.max > 0)) err(at("loop", "max"), "A looping pattern needs loop.max (a positive integer)", "Set loop.max so the loop is bounded");
      if (pat.loop.until != null) expr(pat.loop.until, at("loop", "until"));
    }
    // no keymap (an instrument channel) takes any key 0-127
    const hasKey = (ch: string, key: number) => { const km = chById.get(ch)?.keymap; return km?.length ? km.some((k: any) => k.key === key) : Number.isInteger(key) && key >= 0 && key <= 127; };
    for (const [ch, steps] of Object.entries<any>(pat.steps ?? {})) {
      if (!chById.has(ch)) { err(at("steps", ch), `Unknown channel '${ch}'`, `Use one of: ${[...chById.keys()].join(", ")}`); continue; }
      if (!Array.isArray(steps) || steps.some((s) => s !== 0 && s !== 1)) err(at("steps", ch), "steps must be an array of 0/1", "e.g. [1,0,0,0, 1,0,0,0]");
      else if (!hasKey(ch, 60)) err(at("steps", ch), `Step notes use key 60 but channel '${ch}' has no instruction for it`, `Add {"key": 60, ...} to the keymap of '${ch}', or leave the keymap out (an instrument channel plays any key)`);
    }
    if (pat.chords != null) try { chart(pat.chords, patLen(pat)); }
    catch (e: any) { err(at("chords"), e.message, `Separate bars with | and chords in a bar with spaces (1, 2, 4, 8 or 16 of them), e.g. "Dm7 | Bbmaj7 | Gm7 | C7sus4 A7". N.C. is no chord. A chart shorter than the pattern repeats`); }
    for (const [ch, f] of Object.entries<any>(pat.follow ?? {})) {
      const c = chById.get(ch), fp = (...k: string[]) => at("follow", ch, ...k);
      if (!c) { err(fp(), `Unknown channel '${ch}'`, `Use one of: ${[...chById.keys()].join(", ")}`); continue; }
      if (!f || typeof f !== "object" || Array.isArray(f)) { err(fp(), "A following channel needs an object", 'Use {} for held chords, or e.g. {"part": "bass", "rhythm": "x---x---x---x---"}'); continue; }
      if (pat.chords == null) err(fp(), `Channel '${ch}' follows chords the pattern does not have`, 'Add "chords" to the pattern, e.g. "Dm7 | Bbmaj7 | Gm7 | A7"');
      if (c.keymap?.length || UNPITCHED.includes(c.sound)) err(fp(), `Channel '${ch}' can't follow chords: ${c.keymap?.length ? "it has a keymap" : `${c.sound} has no pitch`}`, "Use an instrument channel (no keymap) with a pitched sound");
      if (f.part != null && !Object.hasOwn(PARTS, f.part)) err(fp("part"), `Unknown part ${JSON.stringify(f.part)}`, `Use one of: ${Object.keys(PARTS).join(", ")}`);
      if (f.rhythm != null && !(typeof f.rhythm === "string" && /^[-x.\s|]*x[-x.\s|]*$/.test(f.rhythm))) err(fp("rhythm"), `Bad rhythm ${JSON.stringify(f.rhythm)}`, 'One character per 16th step: x plays, - holds, . rests, e.g. "x--x--x-........"');
      if (f.around != null && !(Number.isInteger(f.around) && f.around >= 24 && f.around <= 96)) err(fp("around"), `Bad key ${JSON.stringify(f.around)}`, "Use a key from 24 to 96, e.g. 60");
    }
    for (const [ch, notes] of Object.entries<any>(pat.notes ?? {})) {
      if (!chById.has(ch)) { err(at("notes", ch), `Unknown channel '${ch}'`, `Use one of: ${[...chById.keys()].join(", ")}`); continue; }
      (notes as any[]).forEach((n, j) => {
        const np = (...k: (string | number)[]) => at("notes", ch, j, ...k);
        if (pos(n.start) == null) err(np("start"), `Bad position ${JSON.stringify(n.start)}`, 'Use a tick count or "bar:step[:tick]" (1-based, 16 steps per bar, e.g. "2:09")');
        if (n.len != null && !(Number.isInteger(n.len) && n.len > 0)) err(np("len"), `Bad length ${JSON.stringify(n.len)}`, "Use a positive tick count (24 ticks per step)");
        if (n.bend != null) { // pitch points [tick from the note's start, semitones from key]: ticks ascend within the note, a straight line between points
          const len = n.len > 0 ? n.len : STEP, b = n.bend;
          if (!Array.isArray(b) || !b.length || b.some((q: any) => !Array.isArray(q) || q.length !== 2 || typeof q[0] !== "number" || typeof q[1] !== "number")) err(np("bend"), `Bad bend ${JSON.stringify(b)}`, "Use a list of [tick, semitones] pairs, e.g. [[0,-2],[24,0]]");
          else b.forEach(([k, st]: number[], i: number) => {
            if (!Number.isInteger(k) || k < 0 || (i && k <= b[i - 1][0])) err(np("bend", i, 0), `Bad bend tick ${JSON.stringify(k)}`, "Use whole ticks from the note's start, 0 or more, each later than the one before");
            else if (k > len) err(np("bend", i, 0), `Bend tick ${k} is past the note's length (${len})`, `Use a tick up to ${len}, or make the note longer`);
            if (!(st >= -48 && st <= 48)) err(np("bend", i, 1), `Bend of ${JSON.stringify(st)} semitones is out of range`, "Use -48 to 48 semitones from the key");
          });
        }
        const key = n.key ?? 60;
        if (!hasKey(ch, key)) {
          const km: any[] = chById.get(ch).keymap ?? [];
          if (km.length) err(np("key"), `Key ${key} is not in the keymap of channel '${ch}'`, `Add an instruction with key ${key} to channel '${ch}', use one of: ${km.map((k) => k.key).join(", ")}, or leave the keymap out (an instrument channel plays any key)`);
          else err(np("key"), `Key ${JSON.stringify(key)} is out of range`, "Use a whole number from 0 to 127");
        }
        if (n.when != null) expr(n.when, np("when"));
        if (n.pass != null) {
          const m = /^(\d+):(\d+)$/.exec(n.pass);
          if (!m || +m[1] < 1 || +m[1] > +m[2]) err(np("pass"), `Bad pass condition ${JSON.stringify(n.pass)}`, 'Use "N:M" with 1 <= N <= M, e.g. "1:2"');
        }
      });
    }
  });

  // arrangements
  arrs.forEach((a, i) => {
    const loops: [number, number, string][] = [];
    if (a.markers != null) {
      if (!Array.isArray(a.markers)) err(ptr("arrangements", i, "markers"), "markers must be an array", 'Use [{"at": "9:01", "text": "..."}]');
      else a.markers.forEach((m: any, j: number) => {
        const mp = (k: string) => ptr("arrangements", i, "markers", j, k);
        if (pos(m?.at) == null) err(mp("at"), `Bad position ${JSON.stringify(m?.at)}`, 'Use a tick count or "bar:step[:tick]"');
        if (typeof m?.text !== "string" || !m.text.trim()) err(mp("text"), "A marker needs text", "Write the note as a non-empty string");
      });
    }
    (a.clips ?? []).forEach((c: any, j: number) => {
      const cp = (...k: (string | number)[]) => ptr("arrangements", i, "clips", j, ...k);
      if ((c.type ?? "pattern") !== "pattern") return err(cp("type"), `Clip type '${c.type}' is not supported yet`, "Only pattern clips are supported in slice 1");
      const pat = patById.get(c.ref);
      if (!pat) return err(cp("ref"), `Unknown pattern '${c.ref}'`, `Use one of: ${[...patById.keys()].join(", ")}`);
      const start = pos(c.start ?? 0);
      if (start == null) return err(cp("start"), `Bad position ${JSON.stringify(c.start)}`, 'Use a tick count or "bar:step[:tick]"');
      if (c.len != null && !(Number.isInteger(c.len) && c.len > 0)) return err(cp("len"), `Bad length ${JSON.stringify(c.len)}`, "Use a positive tick count");
      if (c.loop ?? pat.loop) loops.push([start, start + (c.len ?? patLen(pat)), cp()]);
    });
    loops.sort((x, y) => x[0] - y[0]).forEach((l, k) => {
      if (k > 0 && l[0] < loops[k - 1][1]) err(l[2], "Looping clips must not overlap", "Move this clip after the previous loop ends");
    });
  });
  if (!arrs.length && !pats.length) err("/arrangements", "Project has nothing to render", "Add a pattern and an arrangement");
  return errs;
}

/** ticks as "bar:step" or "bar:step:tick" (the reverse of pos()) */
export const tickPos = (t: number) => { const r = t % BAR, s = `${Math.floor(t / BAR) + 1}:${String(Math.floor(r / STEP) + 1).padStart(2, "0")}`; return r % STEP ? `${s}:${r % STEP}` : s; };
const spansOf = (pat: any) => { try { return pat?.chords == null ? [] : chart(pat.chords, patLen(pat)); } catch { return []; } }; // a chart that can't be read is a validation error, not a crash
/** Every note a pattern plays, `start` in ticks from its start: its steps (key 60), its notes, and the channels that follow its chords */
export function patNotes(pat: any): any[] {
  const base = { vel: 0.5, pan: 0, fine: 0, text: "", slide: false, len: STEP, key: 60 }, out: any[] = [], spans = spansOf(pat);
  for (const [ch, steps] of Object.entries<number[]>(pat.steps ?? {})) steps.forEach((s, i) => s && out.push({ ...base, ch, start: i * STEP }));
  for (const [ch, ns] of Object.entries<any[]>(pat.notes ?? {})) for (const n of ns) out.push({ ...base, ...n, ch, start: pos(n.start) });
  for (const [ch, f] of Object.entries<any>(pat.follow ?? {})) for (const n of followNotes(spans, f, patLen(pat))) out.push({ ...base, ...n, ch });
  return out;
}
/** "Split by instrument": JSON Patch ops that give each channel of a pattern a pattern of its own (`verse-drums`), and each of its clips a clip per channel, on a track named after the channel. The song plays the same.
 *  Every clip of it splits at once, so repeats stay linked. Throws if it plays fewer than two channels, or loops: its channels repeat together, which separate clips can't. */
export function splitPattern(p: any, id: string): any[] {
  const pats: any[] = p.patterns ?? [], arrs: any[] = p.arrangements ?? [], chs: any[] = p.channels ?? [], i = pats.findIndex((x) => x.id === id), pat = pats[i], K = ["steps", "notes", "follow"];
  if (!pat) throw new Error(`no pattern '${id}'`);
  const name = pat.name ?? id, used = [...new Set([...chs.map((c) => c.id), ...K.flatMap((k) => Object.keys(pat[k] ?? {}))])] // channel order, as the engine plays them
    .filter((ch) => pat.steps?.[ch]?.some(Boolean) || pat.notes?.[ch]?.length || pat.follow?.[ch]);
  if (used.length < 2) throw new Error(`${name} has no second instrument to split off`);
  if (pat.loop || arrs.some((a) => a.clips?.some((c: any) => c.ref === id && c.loop))) throw new Error(`${name} loops, and its instruments have to repeat together`);
  const taken = new Set(pats.map((x) => x.id));
  const parts = used.map((ch) => {
    const label = chs.find((c) => c.id === ch)?.name ?? ch, part = { ...pat, id: `${id}-${ch}`, name: `${name} · ${label}` };
    for (let n = 2; taken.has(part.id); n++) part.id = `${id}-${ch}-${n}`;
    taken.add(part.id);
    for (const k of K) { delete part[k]; if (pat[k]?.[ch]) part[k] = { [ch]: pat[k][ch] }; }
    return { part, label };
  });
  const ops: any[] = [{ op: "remove", path: `/patterns/${i}` }, ...parts.map(({ part }, k) => ({ op: "add", path: `/patterns/${i + k}`, value: part }))];
  arrs.forEach((a, ai) => {
    const clips: any[] = a.clips ?? [], tracks: any[] = [...(a.tracks ?? [{ name: "Main" }])];
    if (!clips.some((c) => c.ref === id)) return;
    for (const c of clips) while (tracks.length <= Math.min(c.track ?? 0, 998)) tracks.push({ name: `Track ${tracks.length + 1}` });
    const span = (c: any) => { const s = pos(c.start ?? 0) ?? 0; return { k: c.track ?? 0, s, e: s + (c.len ?? patLen(pats.find((x) => x.id === c.ref))) }; }, placed = clips.filter((c) => c.ref !== id).map(span);
    const trackFor = (label: string, { s, e }: { s: number; e: number }) => { // its own track, or "Drums 2" where another clip already plays on it
      for (let n = 1; ; n++) {
        const t = n > 1 ? `${label} ${n}` : label; let k = tracks.findIndex((x) => x?.name === t);
        if (k < 0) k = tracks.push({ name: t }) - 1;
        if (!placed.some((o) => o.k === k && o.s < e && s < o.e)) { placed.push({ k, s, e }); return k; }
      }
    };
    const value = clips.flatMap((c) => c.ref !== id ? [c] : parts.map(({ part, label }) => ({ ...c, ref: part.id, track: trackFor(label, span(c)) }))); // in place: clips that start together play in this order
    ops.push({ op: "add", path: `/arrangements/${ai}/clips`, value }, { op: "add", path: `/arrangements/${ai}/tracks`, value: tracks });
  });
  return ops;
}
/** What a pattern's chords mean, for the studio and the score: the chords with positions, the notes its following channels play, and the held notes that clash ({ch, j: index in its notes, key, at, chord, tone}). null without chords. */
export function harmony(p: any, pat: any) {
  const spans = spansOf(pat);
  if (!spans.length) return null;
  const pitched = (id: string) => { const c = (p.channels ?? []).find((x: any) => x.id === id); return c && (!c.keymap?.length || c.sound) && !UNPITCHED.includes(c.sound); }; // a keymap with no sound: its keys are instructions
  return { spans, follow: Object.fromEntries(Object.entries<any>(pat.follow ?? {}).map(([ch, f]) => [ch, followNotes(spans, f, patLen(pat))])),
    clashes: Object.entries<any[]>(pat.notes ?? {}).filter(([ch]) => pitched(ch)).flatMap(([ch, ns]) => ns.flatMap((n, j) => {
      const key = n.key ?? 60, c = clash(spans, { start: pos(n.start) ?? 0, len: n.len ?? STEP, key });
      return c ? [{ ch, j, key, ...c }] : [];
    })) };
}
/** Compile the chosen arrangement (or one pattern) into a plan: clips with absolute-tick notes. */
export function compile(p: any, opts: { arrangement?: string; pattern?: string }) {
  const chIdx = new Map<string, number>((p.channels ?? []).map((c: any, i: number) => [c.id, i]));
  const pats = new Map<string, any>((p.patterns ?? []).map((x: any) => [x.id, x]));
  let raw: { id: string; pat: any; start: number; len: number; loop: any }[];
  if (opts.pattern) {
    const pat = pats.get(opts.pattern);
    if (!pat) throw new Error(`No pattern '${opts.pattern}'`);
    raw = [{ id: pat.id, pat, start: 0, len: patLen(pat), loop: pat.loop }];
  } else {
    const arr = opts.arrangement ? p.arrangements?.find((a: any) => a.id === opts.arrangement) : p.arrangements?.[0];
    if (!arr) throw new Error(opts.arrangement ? `No arrangement '${opts.arrangement}'` : "Project has no arrangements (use --pattern)");
    raw = (arr.clips ?? []).filter((c: any) => (c.type ?? "pattern") === "pattern").map((c: any, j: number) => {
      const pat = pats.get(c.ref);
      return { id: `${arr.id}:${j}`, pat, start: pos(c.start ?? 0)!, len: c.len ?? patLen(pat), loop: c.loop ?? pat.loop };
    });
  }
  const clips = raw.sort((a, b) => a.start - b.start).map((c) => {
    const notes = patNotes(c.pat);
    // stable order: start, then channel order, then definition order (sort is stable)
    notes.sort((a, b) => a.start - b.start || chIdx.get(a.ch)! - chIdx.get(b.ch)!);
    for (const n of notes) { n.start += c.start; }
    return { id: c.id, patternId: c.pat.id, start: c.start, len: c.len, loop: c.loop ?? null, index: 0,
      notes: notes.filter((n) => n.start < c.start + c.len) };
  });
  const points = [...new Set(clips.flatMap((c) => [...c.notes.map((n) => n.start), ...(c.loop ? [c.start + c.len] : [])]))].sort((a, b) => a - b);
  return { clips, points };
}

/** The render's sections: every clip edge cuts the timeline; each piece that some clip covers is one section, with its span in seconds at the song's tempo */
export function sectionsOf(p: any, o: { arrangement?: string; pattern?: string }) {
  const clips: { patternId: string; start: number; len: number }[] = compile(p, o).clips;
  const cuts = [...new Set(clips.flatMap((c) => [c.start, c.start + c.len]))].sort((x, y) => x - y), sec = (t: number) => t * 60 / (p.clock?.bpm ?? 120) / 96;
  const out: { from: string; to: string; patterns: string[]; span: [number, number] }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]], covering = clips.filter((c) => c.start <= a && c.start + c.len >= b);
    if (covering.length) out.push({ from: tickPos(a), to: tickPos(b), patterns: [...new Set(covering.map((c) => c.patternId))], span: [sec(a), sec(b)] });
  }
  return out;
}
