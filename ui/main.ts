// AgentLoops Studio, browser side. Served type-stripped by src/studio.ts; Preact + htm come from node_modules through the import map.
// One global store S, re-rendered from the root on every change (Preact diffs it, so focus and drags survive). Gesture state lives in module variables.
import { h, render } from "preact";
import htm from "htm";
import { Mixer, Monitor, Piano, Playlist, Rack, Tracer, autoscroll, clipsOf, selChannel } from "./panels.ts";
import { Browser, ChannelWin, LoopPop, Menu, Picker, SlotEditor, loadCatalog, loadSongs, menu, openLoop, openPicker, newPattern, patternMenu } from "./make.ts";
import { blip, chime, click, preload, renderWav, rest, setMetro, setOn, setVol, songMix, sound, heard, hush, joinSample, loaded, stopAll, unlock, voiceEnd, voiceStart } from "./sound.ts";

/** the score for a query string ("pattern=x" or "arrangement=y") */
async function getScore(q: string) {
  const score = await (await fetch(`/api/score?${q}`)).json();
  if (score.error) throw new Error(score.error);
  return score;
}
/** fetch the score and bounce it offline to WAV bytes */
async function bounce(q: string, tempo?: number) {
  const score = await getScore(q);
  return { score, wav: await renderWav({ ...score, ...(tempo ? { bpm: tempo } : {}) }) };
}
/** Ctrl+Alt+R: bounce the song (SONG) or current pattern (PAT) to a WAV, offline, and download it. Shift: the host saves an MP3 in the project folder instead. */
export async function exportAudio(toFolder = false) {
  if (S.exporting) return;
  S.exporting = true; paint();
  try {
    const q = S.mode === "pat" ? `pattern=${encodeURIComponent(curPattern()?.id ?? "")}` : `arrangement=${encodeURIComponent(S.project.arrangements?.[0]?.id ?? "")}`;
    if (toFolder) { // same path as the MCP tool: about 0.3x the song's length, and it refuses to overwrite a file of the same name
      S.notice = "Rendering MP3 for the project folder…"; paint();
      const r = await fetch("/api/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(S.mode === "pat" ? { pattern: curPattern()?.id } : { arrangement: S.project.arrangements?.[0]?.id }) }), j = await r.json();
      if (!r.ok) throw new Error(j.error);
      S.notice = `Saved ${j.file.split("/").pop()} (${j.seconds} s)${j.note ? `: ${j.note}` : ""}`;
      return;
    }
    const { score, wav } = await bounce(q, bpm());
    const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" })), a = document.createElement("a");
    a.href = url; a.download = `${(score.name ?? "song").replace(/[^\w.-]+/g, "-")}.wav`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
    S.notice = `Exported ${a.download}`;
  } catch (e: any) { S.notice = `Export failed: ${e.message}`; }
  finally { S.exporting = false; paint(); }
}

/** The host asked this tab (or a headless browser, via ?export=<id>) to render audio: bounce, then upload to /api/export/:id (or report the error). */
const cancelled = new Set<string>();
async function hostExport(x: { id: string; arrangement?: string; pattern?: string; stems?: boolean }) {
  const up = (body: BodyInit, type: string, to = "") => fetch(`/api/export/${x.id}${to}`, { method: "POST", headers: { "content-type": type }, body });
  try {
    const q = x.pattern ? `pattern=${encodeURIComponent(x.pattern)}` : x.arrangement ? `arrangement=${encodeURIComponent(x.arrangement)}` : "";
    if (x.stems) { // one render per channel that sounds, one after the other in this page, each uploaded before the next starts
      const score = await getScore(q), on = new Set(score.notes.map((n: any) => n.ch));
      for (const c of score.channels.filter((c: any) => on.has(c.id))) {
        const wav = await renderWav(score, undefined, c.id);
        if (cancelled.delete(x.id)) return;
        const r = await up(wav, "audio/wav", `/stem?ch=${encodeURIComponent(c.id)}`);
        if (!r.ok) throw new Error((await r.json()).error);
      }
      await up(JSON.stringify({ done: true }), "application/json");
      return;
    }
    const { wav } = await bounce(q);
    if (cancelled.delete(x.id)) return;
    const r = await up(wav, "audio/wav");
    if (!r.ok) throw new Error((await r.json()).error);
  } catch (e: any) { if (!cancelled.has(x.id)) await up(JSON.stringify({ error: e.message }), "application/json").catch(() => {}); }
}

export const html = htm.bind(h);
export const esc = (s: any) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const ptr = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
export const BAR = 384, STEP = 24;
/** tick count or "bar:step[:tick]" -> ticks (mirror of src/project.ts pos) */
export const pos = (v: any): number => {
  if (Number.isInteger(v)) return v;
  const m = /^(\d+):(\d+)(?::(\d+))?$/.exec(String(v));
  return m ? (+m[1] - 1) * BAR + (+m[2] - 1) * STEP + +(m[3] ?? 0) : 0;
};
export const posStr = (t: number) => `${Math.floor(t / BAR) + 1}:${String(Math.floor((t % BAR) / STEP) + 1).padStart(2, "0")}`;
const lcdPos = (t: number) => `${Math.floor(t / BAR) + 1}:${String(Math.floor((t % BAR) / STEP) + 1).padStart(2, "0")}:${String(Math.floor(t % STEP)).padStart(2, "0")}`;
export const patLen = (pat: any) => (pat?.lengthSteps ?? 16) * STEP;

type Run = { id?: string; running: boolean; start: number; end?: number; pos?: string; tick: number; at: number; pass: number; cost: number; budget?: number; pattern?: string;
  repeat?: number; pace?: number; voices: Map<number, any>; buses: Record<string, { frames: number; cost: number; errors: number; at?: number }>; summary?: any; error?: string };
const newRun = (e?: any): Run => ({ id: e?.runId, running: !!e, start: e?.at ?? 0, tick: e?.from ?? 0, at: e?.at ?? 0, pass: 0, cost: 0, budget: e?.budget, pattern: e?.pattern, repeat: e?.repeat, pace: e?.pace, voices: new Map(), buses: {} });
export const S: any = {
  project: null, errors: [], takes: [], latest: null, events: [] as any[], file: "", serverPlaying: false,
  mode: "pat", pattern: null as string | null, channel: null as string | null, cache: false, voice: null as number | null, panel: "playlist",
  run: newRun(), monitor: [] as any[], monitorBus: "master", monTab: "master", mixTab: "channels", preview: new Map<string, string>(),
  runs: [] as any[], // one entry per run (a PAT repeat or a song play): {id, repeat, master: [frames], ended, cached}
  flash: new Set<string>(), lastHarness: null as any, bpm: null as number | null, showErrors: false,
  loop: null as any, repeats: 0, capUsd: null as number | null, notice: null as string | null, meters: {} as Record<string, any>, sendMode: "final",
  from: 0, // song position (ticks): where SONG Play starts, set by clicking the Playlist ruler
  menu: null as any, picker: null as any, slotEd: null as any, pop2: null as any, wins: {} as Record<string, any>, docks: {} as Record<string, any>, drop: null as string | null, // the side a dragged window would dock to
 
  connect: { res: {} as Record<string, any>, busy: null as string | null },
};
export const playing = () => S.run.running || S.serverPlaying;
export const bpm = () => S.bpm ?? S.project?.clock?.bpm ?? 120;

export async function post(path: string, body: any = {}) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) setHint(`${path.slice(5)} refused: ${String((await r.json()).error).split("\n")[0]}`);
  return r.ok;
}
/** Every studio edit: one JSON Patch, one undo step, source "studio". */
export const patch = (ops: any[], summary: string, extra: object = {}): Promise<boolean> => (ops.length ? post("/api/patch", { ops, summary, ...extra }) : Promise.resolve(false));
/** whether to show a dollar amount: only llm.agent channels cost money, so a song without one hides its zeros. A script may report a cost of its own; that always shows */
export const showUsd = (usd = 0) => usd > 0 || (S.project?.channels ?? []).some((c: any) => c.generator?.plugin === "llm.agent");
/** the PAT loop's spend cap: set by clicking the cost meter, else 3 x the run budget, else $1 (the server applies the same default) */
export const loopCap = () => S.capUsd ?? (S.project?.budgets?.runUsd > 0 ? S.project.budgets.runUsd * 3 : 1);
let warned = (() => { try { return sessionStorage.getItem("agentloops.loop.warned") === "1"; } catch { return false; } })();
const songBody = (extra: object = {}) => ({ arrangement: S.project.arrangements?.[0]?.id, cache: S.cache ? "prefer" : "fresh", pace: "project", from: S.from, ...extra });
/** FL's song position: a click on the Playlist ruler. Switches to SONG; a song that is playing restarts from there. */
export function seek(t: number) {
  S.from = t; S.mode = "song"; paint();
  if (S.run.running && !S.run.pattern && !S.loop) { unlock(); post("/api/run", songBody({ restart: true })); }
}
let starting = false;
async function play() {
  unlock();
  if (playing()) return post("/api/stop");
  if (starting) return;
  starting = true;
  const slow = setTimeout(() => setHint("Loading the song's recordings…"), 200);
  await loaded(); clearTimeout(slow); starting = false;
  S.notice = null;
  if (S.mode !== "pat") return post("/api/run", songBody());
  if (!warned && (S.project.channels ?? []).some((c: any) => c.generator?.plugin === "llm.agent" && !c.mute)) { // once per session: looping real models costs money
    if (!confirm(`PAT play repeats this pattern until you stop it, and each repeat runs its llm.agent channels again, which costs money. Voices whose prompt and inputs did not change replay from the cache for free. The loop stops by itself at $${loopCap().toFixed(2)} (click the cost meter to change it). Play?`)) return;
    warned = true; try { sessionStorage.setItem("agentloops.loop.warned", "1"); } catch {}
  }
  return post("/api/run", { pattern: curPattern()?.id, pace: "project", capUsd: loopCap(), ...(S.repeats ? { repeats: S.repeats } : {}) });
}
export const curPattern = () => (S.project?.patterns ?? []).find((p: any) => p.id === S.pattern) ?? S.project?.patterns?.[0];
export const chColor = (id: string) => (S.project?.channels ?? []).find((c: any) => c.id === id)?.color ?? "#9aa5ae";
export const chName = (id: string) => (S.project?.channels ?? []).find((c: any) => c.id === id)?.name ?? id;

// ---- run state, rebuilt from the shared event log ----
/** absolute run tick -> {pat, rel}: which pattern the head is in and where */
const wrap = (t: number, len: number) => (t > 0 && t % len === 0 ? len : t % len); // the end of a pattern stays at its end, not back at 1:01
const plays = (pat: any, ch: string) => !!(pat?.notes?.[ch]?.length || pat?.steps?.[ch]?.some(Boolean) || pat?.follow?.[ch]);
/** `of`: several clips can play at once; take the one with this pattern, or that plays this channel, if there is one */
export function relTick(r: Run, t: number, of: { pat?: string; ch?: string } = {}) {
  if (r.pattern) { const pat = (S.project?.patterns ?? []).find((p: any) => p.id === r.pattern); return { pat: r.pattern, rel: wrap(t, Math.max(1, patLen(pat))) }; }
  const cs: any[] = clipsOf(), now = cs.filter((c) => t >= c.s && t < c.s + c.l && (!of.ch || plays(c.p, of.ch)));
  const c = now.find((c) => c.ref === of.pat) ?? now[0] ?? cs.findLast((c) => t >= c.s);
  return { pat: c?.ref, rel: c ? wrap(Math.min(t - c.s, c.l), Math.max(1, patLen(c.p))) : t };
}
/** FL pitch names: 60 is C5 (the same as src/project.ts) */
export const pitchName = (k: number) => ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][k % 12] + Math.floor(k / 12);
export const noteKey = (pat: string, ch: string, key: number, rel: number) => `${pat}|${ch}|${key}|${rel}`;
export const audible = (ch: string) => { const cs: any[] = S.project?.channels ?? [], c = cs.find((x) => x.id === ch); return !!c && !c.mute && (!cs.some((x) => x.solo) || !!c.solo); };
const plugin = (ch: string) => (S.project?.channels ?? []).find((c: any) => c.id === ch)?.generator?.plugin;
function applyEvent(e: any, live: boolean) {
  const r: Run = S.run, hist = S.runs.find((x: any) => x.id === e.runId);
  if (e.type === "song.open") { // the studio switched songs: earlier runs belong to the old one
    Object.assign(S, { run: newRun(), runs: [], monitor: [], meters: {}, voice: null, channel: null, pattern: null, loop: null });
    S.preview.clear();
    if (live) { for (const k of Object.keys(S.wins)) if (k.startsWith("ch:")) delete S.wins[k]; loadSongs(); }
    return;
  }
  if (e.type === "loop.end" && live && e.reason !== "stopped") S.notice = `Loop ended: ${e.reason}`;
  if (e.type === "frame" && e.bus) { // meters: each frame kicks the level, which decays; the peak holds (see tick)
    const m = (S.meters[e.bus] ??= { lv: 0, at: 0, pk: 0, pkAt: 0 }), lv = Math.min(1, m.lv * Math.exp(-(e.at - m.at) / 900) + 0.34);
    Object.assign(m, { lv, at: e.at }); if (lv >= peak(m, e.at)) Object.assign(m, { pk: lv, pkAt: e.at });
  }
  if (e.type === "run.start") { S.run = newRun(e); S.runs.push({ id: e.runId, repeat: e.repeat, pattern: e.pattern, master: [] }); if (S.runs.length > 60) S.runs.shift(); }
  if (e.type === "run.end" && hist) Object.assign(hist, { ended: true, cached: !e.summary?.voicesRun && e.summary?.cacheHits > 0 });
  if (e.type === "frame" && e.bus === "master" && e.final && hist) hist.master.push(e);
  if (live) heard(e.at); // the lookahead's clock, from every live event
  if (live && e.runId === r.id) { // sonification: only for what happens now, never for the replayed log
    const id = `${e.runId}:${e.voice}`;
    if (e.type === "voice" && e.phase === "start" && audible(e.channel)) {
      const c = (S.project?.channels ?? []).find((x: any) => x.id === e.channel); // the note rings for its length at tempo, longer while the agent runs
      voiceStart(id, e.key, plugin(e.channel), { sound: c?.sound, gain: c?.gain, vel: e.vel, pan: e.pan, text: e.text, bend: e.bend, ch: e.channel, dur: ((e.len ?? 0) * 60) / bpm() / 96, off: ((e.offset ?? 0) * 60) / bpm() / 96, bpm: bpm(), mix: c?.mix, samples: S.sampleUrls?.[e.channel], gate: c?.gate, synth: c?.synth }, e.at);
    }
    if (e.type === "voice" && e.phase === "end") voiceEnd(id, e.status === "failed" && audible(e.channel), e.at);
    if (e.type === "frame" && e.kind === "error") blip();
    if (e.type === "frame" && e.bus === "master" && e.final && e.kind !== "error" && !(r as any).chimed) { (r as any).chimed = true; chime(); } // once per run: the song landed
    if (e.type === "run.end") stopAll();
  }
  if (e.type === "run.start") return;
  if (e.runId && e.runId !== r.id) return; // a line from an older run
  if (e.type === "run.end") Object.assign(r, { running: false, end: e.at, summary: e.summary, error: e.error, cost: e.summary?.costUsd ?? r.cost });
  else if (["barrier", "pass", "voice", "frame"].includes(e.type)) {
    r.pass = e.pass; r.cost = e.costUsd;
    if (e.type === "barrier" || e.type === "pass") { r.tick = e.tick ?? pos(e.pos ?? 0); r.at = e.at; if (e.pos) r.pos = e.pos; }
    if (e.type === "voice") {
      r.voices.set(e.voice, { ...r.voices.get(e.voice), ...e, ...(e.phase === "start" ? { startAt: e.at } : {}), status: ({ start: "running", wait: "waiting", resume: "running" } as any)[e.phase] ?? e.status });
      if (e.phase === "end") {
        const b = (r.buses[e.bus] ??= { frames: 0, cost: 0, errors: 0 });
        b.cost += e.voiceCostUsd ?? 0; if (e.status === "failed") b.errors++;
        if (e.tick != null && e.text) { const { pat, rel } = relTick(r, e.tick, { ch: e.channel }); S.preview.set(noteKey(pat, e.channel, e.key, rel), e.text); }
      }
    }
    if (e.type === "frame") {
      const b = (r.buses[e.bus] ??= { frames: 0, cost: 0, errors: 0 });
      b.frames++; b.at = e.at; if (e.kind === "error") b.errors++;
      S.monitor.push({ ...e, repeat: r.repeat }); if (S.monitor.length > 400) S.monitor.shift();
    }
  }
}
function onEvent(e: any, live: boolean) {
  S.events.push(e); if (S.events.length > 400) S.events.shift();
  if (live) lastLive = Date.now();
  if (String(e.source).startsWith("mcp:") && (e.type === "edit" || e.type === "run.start")) { S.lastHarness = e; if (live) tryFlash(); }
  applyEvent(e, live);
}

// ---- edit flash: diff the old and new project by id, show it when an MCP edit caused it ----
let pending: { ids: Set<string>; at: number } | null = null;
function diff(a: any, b: any) {
  const ids = new Set<string>(), j = JSON.stringify;
  const cmp = (kind: string, xs: any[] = [], ys: any[] = []) => {
    const old = new Map(xs.map((x) => [x.id, j(x)]));
    for (const y of ys) if (old.get(y.id) !== j(y)) ids.add(`${kind}:${y.id}`);
  };
  cmp("ch", a?.channels, b?.channels); cmp("pat", a?.patterns, b?.patterns); cmp("bus", a?.mixer?.buses, b?.mixer?.buses);
  if (j(a?.mixer?.master) !== j(b?.mixer?.master)) ids.add("bus:master");
  if (j(a?.arrangements) !== j(b?.arrangements)) ids.add("arr");
  for (const p of b?.patterns ?? []) for (const ch of [...Object.keys(p.notes ?? {}), ...Object.keys(p.steps ?? {})]) {
    const o = (a?.patterns ?? []).find((x: any) => x.id === p.id);
    if (j(o?.notes?.[ch]) !== j(p.notes?.[ch]) || j(o?.steps?.[ch]) !== j(p.steps?.[ch])) ids.add(`ch:${ch}`);
  }
  return ids;
}
function tryFlash() {
  const h = S.lastHarness;
  if (!pending || !h || Math.abs(h.at - pending.at) > 2500) return;
  for (const id of pending.ids) S.flash.add(id);
  const ids = pending.ids; pending = null; paint();
  setTimeout(() => { for (const id of ids) S.flash.delete(id); paint(); }, 1500);
}
export const fl = (id: string) => (S.flash.has(id) ? " flash" : "");
const flags = new Map<string, boolean>(); // mute and solo clicks on their way to the server: `channel key` -> value
/** set mute or solo on channels: heard and shown at once, then saved as one edit */
export function setFlags(set: { id: string; k: "mute" | "solo"; v: boolean }[], summary: string) {
  const chs: any[] = S.project.channels, put = (x: typeof set[0], v: boolean) => { const c = S.project.channels.find((c: any) => c.id === x.id); if (c) c[x.k] = v; };
  for (const x of set) { put(x, x.v); flags.set(`${x.id} ${x.k}`, x.v); }
  listen(); paint();
  patch(set.map((x) => ({ op: "add", path: `/channels/${chs.findIndex((c) => c.id === x.id)}/${x.k}`, value: x.v })), summary).then((ok) => {
    for (const x of set) if (flags.get(`${x.id} ${x.k}`) === x.v) { flags.delete(`${x.id} ${x.k}`); if (!ok) put(x, !x.v); }
    if (!ok) { listen(); paint(); }
  });
}
let lit = "";
/** the sound follows the mute lights: what rings goes silent or comes back, and a recording joins in where the song is */
function listen() {
  hush(audible);
  const now = (S.project?.channels ?? []).filter((c: any) => audible(c.id)).map((c: any) => c.id).join();
  if (now !== lit) { lit = now; join(); }
}
function join() {
  const r: Run = S.run;
  if (!r.running || !r.pace) return;
  const { t } = head(), mpt = 60000 / r.pace / 96, chs = S.project.channels.filter((c: any) => c.sound === "sample" && audible(c.id));
  const one = r.pattern && (S.project.patterns ?? []).find((p: any) => p.id === r.pattern);
  for (const cl of r.pattern ? [{ p: one, s: 0, l: patLen(one) }] : clipsOf()) for (const c of chs) for (const n of cl.p?.notes?.[c.id] ?? []) {
    const at = pos(n.start), s = cl.s + at;
    if (s < t && at < cl.l) joinSample(n.key ?? 60, { gain: c.gain, vel: n.vel, pan: n.pan, ch: c.id, bpm: bpm(), mix: c.mix, samples: S.sampleUrls?.[c.id], gate: c.gate }, r.at + (s - r.tick) * mpt);
  }
}
function setState(st: any, live: boolean) {
  for (const c of st.project?.channels ?? []) for (const k of ["mute", "solo"]) if (flags.has(`${c.id} ${k}`)) c[k] = flags.get(`${c.id} ${k}`);
  const ids = live ? diff(S.project, st.project) : new Set<string>();
  Object.assign(S, { project: st.project, errors: st.errors, takes: st.takes, latest: st.latest, file: st.file, serverPlaying: st.running, loop: st.loop ?? null, sampleUrls: st.sampleUrls, harmony: st.harmony ?? {} });
  listen();
  preload(st.project, st.sampleUrls, st.harmony, join); // the sample files the song plays start downloading when it opens or changes
  songMix(st.project?.mix);
  if (S.bpm != null && S.bpm === st.project?.clock?.bpm) S.bpm = null; // the tempo edit landed
  if (S.pattern && !curPattern()?.id) S.pattern = null;
  if (ids.size) { pending = { ids, at: Date.now() }; tryFlash(); }
}

// ---- windows: the Playlist fills the middle; the rest dock around it (several on one side are tabs) or float over it ----
export const WINS: Record<string, { title: string; key: string; panel: string }> = {
  playlist: { title: "Playlist", key: "F5", panel: "playlist" }, rack: { title: "Channel rack", key: "F6", panel: "rack" }, piano: { title: "Piano roll", key: "F7", panel: "pianoroll" },
  mixer: { title: "Mixer", key: "F9", panel: "mixer" }, tracer: { title: "Tracer", key: "F10", panel: "tracer" }, monitor: { title: "Monitor", key: "F11", panel: "monitor" },
  browser: { title: "Browser", key: "Alt+F8", panel: "browser" },
};
const KEYS: Record<string, string> = Object.fromEntries(Object.entries(WINS).map(([id, w]) => [w.key, id]));
type Side = "left" | "bottom" | "right";
const SIDES: Side[] = ["left", "bottom", "right"];
/** every window has a floating place and size; `dock` is the side it is docked to, if any */
const defaultWins = (): Record<string, any> => ({
  playlist: { open: true }, rack: { x: 160, y: 60, w: 720, h: 340, open: true, dock: "bottom" }, piano: { x: 190, y: 90, w: 900, h: 420, open: true, dock: "bottom" },
  mixer: { x: 220, y: 120, w: 900, h: 340, open: true, dock: "bottom" }, tracer: { x: 250, y: 150, w: 980, h: 420, open: false, dock: "bottom" },
  monitor: { x: 280, y: 60, w: 440, h: 560, open: true, dock: "right" }, browser: { x: 130, y: 60, w: 260, h: 560, open: false, dock: "left" },
});
/** a side's size (px: a width, or the bottom's height) and the tab it shows */
const defaultDocks = (): Record<Side, { size: number; tab: string }> => ({ left: { size: 250, tab: "browser" }, bottom: { size: 320, tab: "rack" }, right: { size: 340, tab: "monitor" } });
const LS = "agentloops.windows.v2"; // v1 had floating windows only
function loadWins() {
  S.wins = defaultWins(); S.docks = defaultDocks();
  try {
    const s = JSON.parse(localStorage.getItem(LS) ?? "{}");
    for (const k in s.wins) if (S.wins[k] || k.startsWith("ch:")) S.wins[k] = s.wins[k];
    for (const k of SIDES) Object.assign(S.docks[k], s.docks?.[k]);
  } catch {}
  zTop = Math.max(...Object.values<any>(S.wins).map((w) => w.z ?? 0));
}
const saveWins = () => { try { localStorage.setItem(LS, JSON.stringify({ wins: S.wins, docks: S.docks })); } catch {} };
let zTop = 10;
/** the windows docked on a side, as tabs, and the one in front */
function docked(side: Side) {
  const ids = Object.keys(S.wins).filter((k) => S.wins[k].open && S.wins[k].dock === side), tab = S.docks[side].tab;
  return { ids, tab: ids.includes(tab) ? tab : ids[0] };
}
const shown = (id: string) => S.wins[id].open && (!S.wins[id].dock || docked(S.wins[id].dock).tab === id);
/** the room a side takes: 0 when nothing is docked there; the Playlist always keeps some */
const dockSize = (side: Side) => (docked(side).ids.length ? Math.round(Math.min(S.docks[side].size, side === "bottom" ? (innerHeight - 40) * 0.75 : innerWidth * 0.4)) : 0);
/** the size of the middle, where the Playlist is (the toolbar is 40 px) */
export const middle = () => ({ w: innerWidth - dockSize("left") - dockSize("right"), h: innerHeight - 40 - dockSize("bottom") });
export function front(id: string) {
  const w = S.wins[id];
  if (S.panel !== id) { S.panel = id; paint(); }
  if (w.dock) { if (S.docks[w.dock].tab !== id) { S.docks[w.dock].tab = id; saveWins(); paint(); } }
  else if (id !== "playlist" && w.z !== zTop) { w.z = ++zTop; paint(); }
}
/** open (creating) a floating window that is not in WINS, like a channel window; new ones cascade */
export function openWin(id: string, w = 560, h = 470) {
  const n = Object.keys(S.wins).filter((k) => k.startsWith("ch:") && S.wins[k].open).length;
  S.wins[id] ??= { x: Math.min(innerWidth - w - 20, 300 + 26 * n), y: 60 + 26 * n, w, h };
  toggleWin(id, true);
}
/** show or hide a window; a tab behind another comes to the front first */
export function toggleWin(id: string, show?: boolean) {
  const w = S.wins[id]; w.open = show ?? !shown(id);
  if (w.open) front(id);
  saveWins(); paint();
}
function dockWin(id: string, side?: Side) {
  const w = S.wins[id];
  if (side) w.dock = side; else delete w.dock;
  front(id); saveWins(); paint();
}
/** a title's or tab's right-click */
export const winMenu = (e: MouseEvent, id: string) => menu(e, [
  ...(id === "playlist" ? [] : [...SIDES.map((side) => ({ label: `Dock ${side === "bottom" ? "at the bottom" : side}`, on: S.wins[id].dock === side, act: () => dockWin(id, side) })),
    { label: "Float", on: !S.wins[id].dock, act: () => dockWin(id) }, "-"]),
  { label: "Default layout", hint: "Put every window back where it started", act: () => { S.wins = defaultWins(); S.docks = defaultDocks(); S.panel = "playlist"; saveWins(); paint(); } }]);
const track = (mv: (e: PointerEvent) => void, done: () => void) => {
  const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); done(); saveWins(); paint(); };
  addEventListener("pointermove", mv); addEventListener("pointerup", up); addEventListener("pointercancel", up);
};
/** drag a window by its title or tab: over a dock or near an edge it docks there on release, anywhere else it floats */
function dragWin(ev: PointerEvent, id: string) {
  if (ev.button !== 0 || (ev.target as HTMLElement).closest("button")) return;
  ev.preventDefault(); front(id);
  const w = S.wins[id], r = document.getElementById("desk")!.getBoundingClientRect(), near = (side: Side) => Math.max(40, dockSize(side));
  let ox = ev.clientX - r.left - w.x, oy = ev.clientY - r.top - w.y, moved = false;
  track((e) => {
    if (!moved && Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < 6) return; // a click on a tab, not a drag
    if (!moved && w.dock) { delete w.dock; w.z = ++zTop; w.w = Math.min(w.w, r.width - 40); w.h = Math.min(w.h, r.height - 40); ox = Math.min(90, w.w / 2); oy = 12; } // a tab comes out under the pointer
    moved = true;
    const x = e.clientX - r.left, y = e.clientY - r.top;
    w.x = Math.max(80 - w.w, Math.min(r.width - 80, x - ox)); w.y = Math.max(0, Math.min(r.height - 26, y - oy));
    S.drop = x < near("left") ? "left" : y > r.height - near("bottom") ? "bottom" : x > r.width - near("right") ? "right" : null;
    paint();
  }, () => { const side = S.drop; S.drop = null; if (moved && side) dockWin(id, side); });
}
function sizeWin(ev: PointerEvent, id: string) {
  if (ev.button !== 0) return;
  ev.preventDefault(); front(id);
  const w = S.wins[id], a = { ...w };
  track((e) => { w.w = Math.max(240, a.w + e.clientX - ev.clientX); w.h = Math.max(120, a.h + e.clientY - ev.clientY); paint(); }, () => {});
}
const setDock = (side: Side, n: number) => { S.docks[side].size = Math.round(Math.max(side === "bottom" ? 120 : 180, n)); paint(); };
function sizeDock(ev: PointerEvent, side: Side) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  const n = dockSize(side);
  track((e) => setDock(side, n + (side === "left" ? e.clientX - ev.clientX : side === "right" ? ev.clientX - e.clientX : ev.clientY - e.clientY)), () => { S.docks[side].size = dockSize(side); });
}
/** what each window shows. `body` runs only while the window is on screen */
function pane(id: string): { title: string; key: string; sub: any; body: () => any; tag?: any; style?: string } {
  const pat = curPattern(), mb = S.monitorBus, w = WINS[id];
  const P: Record<string, () => { sub: any; body: () => any }> = {
    rack: () => ({ sub: `${pat?.name ?? pat?.id ?? "no pattern"} · ${pat?.lengthSteps ?? 16} steps`, body: Rack }),
    piano: () => ({ sub: `${chName(selChannel() ?? "")} · ${pat?.name ?? ""}`, body: Piano }),
    mixer: () => ({ sub: S.mixTab === "channels" ? `${S.project?.channels?.length ?? 0} channels` : `${(S.project?.mixer?.buses?.length ?? 0) + 1} buses · monitoring ${mb}`, body: Mixer }),
    tracer: () => ({ sub: S.latest ? `take ${S.latest.run.id}` : "", body: Tracer }),
    monitor: () => ({ sub: S.monTab === "live" ? "live, this pass" : S.monTab === "bus" ? `bus ${mb}` : "Master", body: Monitor }),
    browser: () => ({ sub: "drag or double-click", body: Browser }),
  };
  if (P[id]) return { title: w.title, key: w.key, ...P[id]() };
  if (id === "connect") return { title: "Connect a harness", key: "", sub: "coding agents", body: Connect };
  const c = (S.project.channels ?? []).find((x: any) => x.id === id.slice(3)); // a channel window
  return { title: c?.name ?? id.slice(3), key: "", style: `--c:${c?.color ?? "#9aa5ae"}`, tag: html`<span class="plug">${c?.generator?.plugin ?? "—"}</span>`, body: () => ChannelWin(id.slice(3)),
    sub: c ? `→ ${c.output && c.output !== "master" ? (S.project.mixer?.buses ?? []).find((x: any) => x.id === c.output)?.name ?? c.output : "Master"}` : "deleted" };
}
const winCls = (id: string) => `${id.startsWith("ch:") ? " chwin" : ""}${S.panel === id ? " front" : ""}`;
const winLabel = (p: { title: string; key: string }) => (p.key ? `${p.title}, ${p.key}` : p.title);
const CloseWin = (id: string, p: { title: string; key: string }) => html`<button class="x" onClick=${() => toggleWin(id, false)} aria-label=${`Close ${p.title}`} data-hint=${p.key ? `Close (${p.key} brings it back)` : "Close"}>×</button>`;
function Dock(side: Side) {
  const { ids, tab } = docked(side);
  if (!ids.length) return null;
  const p = pane(tab), tall = side === "bottom";
  return html`<section class=${`dock ${side}`} key=${side} style=${`${tall ? "height" : "width"}:${dockSize(side)}px`}>
    <i class="split-bar" role="separator" tabindex="0" aria-orientation=${tall ? "horizontal" : "vertical"} aria-label=${`Resize the ${side} dock`} aria-valuenow=${dockSize(side)} data-hint="Drag to resize" onPointerDown=${(e: PointerEvent) => sizeDock(e, side)}
      onKeyDown=${(e: KeyboardEvent) => { const d = ({ ArrowUp: tall ? 20 : 0, ArrowDown: tall ? -20 : 0, ArrowRight: side === "left" ? 20 : side === "right" ? -20 : 0, ArrowLeft: side === "left" ? -20 : side === "right" ? 20 : 0 } as any)[e.key]; if (d) { e.preventDefault(); setDock(side, dockSize(side) + d); saveWins(); } }}></i>
    <header class="tabs" role="tablist">${ids.map((id) => { const q = pane(id); return html`<div class=${`tab${winCls(id)}`} key=${id} role="tab" tabindex="0" aria-selected=${id === tab} aria-label=${winLabel(q)} style=${q.style ?? ""}
      onPointerDown=${(e: PointerEvent) => dragWin(e, id)} onContextMenu=${(e: MouseEvent) => winMenu(e, id)} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) front(id); }}
      data-hint=${`${winLabel(q)}. Drag it out to float it, or to another edge to dock it there. Right-click for more.`}><b>${q.title}</b>${id === tab ? CloseWin(id, q) : html`<kbd>${q.key}</kbd>`}</div>`; })}<span class="sub">${p.sub}</span></header>
    <section class="wbody" id=${tab} key=${tab} tabindex="-1" role="tabpanel" aria-label=${winLabel(p)} style=${p.style ?? ""} onPointerDown=${() => front(tab)}>${p.body()}</section></section>`;
}
function Float(id: string) {
  const w = S.wins[id], p = pane(id);
  return html`<section id=${id} key=${id} class=${`win${winCls(id)}`} tabindex="-1" aria-label=${winLabel(p)}
      style=${`left:min(${w.x}px,100% - 80px);top:min(${w.y}px,100% - 26px);width:${w.w}px;height:${w.h}px;z-index:${10 + (w.z ?? 0)};${p.style ?? ""}`} onPointerDown=${() => front(id)}>
    <header class="tbar" onPointerDown=${(e: PointerEvent) => dragWin(e, id)} onContextMenu=${(e: MouseEvent) => winMenu(e, id)} data-hint=${`${p.title}: drag the title to move it, or to an edge to dock it. Right-click for more.${p.key ? ` ${p.key} shows or hides it.` : ""}`}>
      <b>${p.title}</b><span class="sub">${p.sub}</span>${p.tag ?? html`<kbd>${p.key}</kbd>`}${CloseWin(id, p)}</header>
    <div class="wbody">${p.body()}</div>
    <i class="grip" onPointerDown=${(e: PointerEvent) => sizeWin(e, id)} aria-hidden="true"></i></section>`;
}
/** where the dragged window will dock */
function Drop() {
  const side: Side | null = S.drop;
  if (!side) return null;
  const n = dockSize(side) || Math.min(S.docks[side].size, innerWidth * 0.4), l = dockSize("left");
  return html`<div class="drop" aria-hidden="true" style=${side === "left" ? `inset:0 auto 0 0;width:${n}px` : side === "bottom" ? `inset:auto 0 0 ${l}px;height:${n}px` : `inset:0 0 ${dockSize("bottom")}px auto;width:${n}px`}></div>`;
}

// ---- toolbar ----
const fmtT = (ms: number) => { const s = Math.max(0, ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(1).padStart(4, "0")}`; };
const ago = (at: number) => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
const NAMES: Record<string, string> = { "claude-code": "Claude Code", "claude-ai": "Claude" };
/** Voices of the running run that wait for the outside harness to answer (a harness channel's note). */
export const waiting = (): any[] => (S.run.running ? [...S.run.voices.values()].filter((v: any) => v.status === "waiting") : []);
export const waitFor = (v: any) => {
  const c = String(v?.source ?? "");
  return c.startsWith("mcp:") ? `⏳ waiting for ${NAMES[c.slice(4)] ?? c.slice(4)}` : "⏳ waiting for your harness: ask it to answer (voice_reply)"; // a run started in the studio has no known client
};
export const who = (src: string) => src?.startsWith("mcp:") ? `via MCP · ${NAMES[src.slice(4)] ?? src.slice(4)}` : src === "cli" ? "CLI" : src ?? "";

// tempo: wheel or drag up/down previews locally; one edit (one undo step) lands when the gesture settles
let tempoT: any;
const setTempo = (v: number) => { S.bpm = Math.round(Math.max(10, Math.min(999, v))); paint(); clearTimeout(tempoT); tempoT = setTimeout(() => post("/api/tempo", { bpm: S.bpm }), 450); };
function tempoDrag(ev: PointerEvent) {
  if (ev.button !== 0) return;
  const y0 = ev.clientY, b0 = bpm();
  const mv = (e: PointerEvent) => setTempo(b0 + (y0 - e.clientY) / 3);
  const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
}

function Toolbar() {
  const r: Run = S.run, pats = S.project?.patterns ?? [], on = playing(), wt = waiting();
  const budget = r.budget ?? S.project?.budgets?.runUsd, pct = budget ? Math.min(100, (r.cost / budget) * 100) : 0;
  const h = S.lastHarness, live = h && Date.now() - h.at < 600_000;
  return html`<header id="toolbar" aria-label="Transport and status">
    <div class="brand" aria-hidden="true">AgentLoops</div>
    <div class="grp">
      <button class=${`tp play${on ? " on" : ""}`} onClick=${play} aria-pressed=${on} aria-label=${on ? "Stop (Space)" : "Play (Space)"}
        data-hint=${on ? "Stop (Space): ends the current run and the loop. The take is still saved." : S.mode === "pat" ? "Play the pattern (Space). It repeats until you stop it; edits land on the next repeat." : "Play the song once (Space)"}>${on ? "■" : "▶"}</button>
      <span class="seg" role="group" aria-label="Play mode (L)">
        <button aria-pressed=${S.mode === "pat"} onClick=${() => { S.mode = "pat"; paint(); }} data-hint="Pattern mode: loop the selected pattern until Stop (L)">PAT</button><button aria-pressed=${S.mode === "song"} onClick=${() => { S.mode = "song"; paint(); }} data-hint="Song mode: play the arrangement in the Playlist once (L)">SONG</button>
      </span>
      <span class="patsel">
        <select aria-label="Pattern" value=${curPattern()?.id} onChange=${(e: any) => { S.pattern = e.target.value; paint(); }} onContextMenu=${patternMenu} data-hint="Selected pattern: shown in the rack and piano roll, played in PAT mode, placed by clicking the Playlist. Right-click for clone, rename and delete.">
          ${pats.map((p: any) => html`<option value=${p.id}>${p.name ?? p.id}</option>`)}</select>
        <button onClick=${newPattern} aria-label="New pattern" data-hint="New empty pattern">+</button>
        <button onClick=${(e: MouseEvent) => openLoop(e, "pattern")} disabled=${!curPattern()} aria-label="Pattern length and loop" data-hint="Pattern length and loop: max passes, until">⟳</button>
        <button onClick=${patternMenu} aria-label="Pattern menu" data-hint="New, clone, rename or delete the pattern">⋯</button></span>
      <select class="reps" aria-label="Stop after N repeats" value=${String(S.repeats)} onChange=${(e: any) => { S.repeats = +e.target.value; paint(); }} data-hint="PAT play: stop after this many repeats (∞ loops until Stop or the spend cap)">
        ${[0, 1, 2, 3, 4, 8, 16].map((n) => html`<option value=${String(n)}>${n ? `×${n}` : "×∞"}</option>`)}</select>
    </div>
    <div class="lcd" data-hint="Song position bar:step:tick, the repeat (PAT loop) and pass, and the elapsed time of the run">
      <span class="big" id="lcd-pos">1:01:00</span>
      <span class="meta"><span>${r.repeat ? `repeat ${r.repeat}` : r.id && !r.pattern ? "song" : "—"}</span><span>pass ${r.pass + 1}</span></span>
      <span class="big dim" id="lcd-time">00:00.0</span>
    </div>
    <div class="lcd tempo" tabindex="0" role="spinbutton" aria-label="Tempo, BPM" aria-valuenow=${bpm()} aria-valuemin="10" aria-valuemax="999"
      onWheel=${(e: WheelEvent) => { e.preventDefault(); setTempo(bpm() + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 10 : 1)); }} onPointerDown=${tempoDrag}
      onKeyDown=${(e: KeyboardEvent) => { const d = ({ ArrowUp: 1, ArrowDown: -1 } as any)[e.key]; if (d) { e.preventDefault(); setTempo(bpm() + d * (e.shiftKey ? 10 : 1)); } }}
      data-hint="Tempo: scroll or drag up/down (Shift: by 10). A speed limit for Play: fast agents play at tempo, slow ones hold the playhead.">
      <span class="big">${bpm().toFixed(0)}</span><span class="meta"><span>BPM</span><span>${S.bpm != null ? "…" : "tempo"}</span></span></div>
    <div class="grp snd">
      <button class=${`spk${sound.on ? " on" : ""}`} aria-pressed=${sound.on} aria-label="Sound" onClick=${() => { setOn(!sound.on); paint(); }}
        onWheel=${(e: WheelEvent) => { e.preventDefault(); setVol(sound.vol + (e.deltaY < 0 ? 0.05 : -0.05)); paint(); }}
        data-hint=${`Sound ${sound.on ? "on" : "off"}, volume ${Math.round(sound.vol * 100)}%. Click to toggle, scroll to change the volume. Each voice is a tone at its note's key while the agent runs; Master frames chime, errors blip.`}>${sound.on ? "♪" : "♪̸"}<small>${Math.round(sound.vol * 100)}</small></button>
      <button class=${`metro${sound.metro ? " on" : ""}`} aria-pressed=${sound.metro} aria-label="Metronome" onClick=${() => { setMetro(!sound.metro); paint(); }} data-hint="Metronome: a click on each beat while playing, accent on the bar">♩</button>
      <button class="metro" aria-label="Export audio" onClick=${(e: MouseEvent) => exportAudio(e.shiftKey)} disabled=${!!S.exporting} data-hint=${`Export audio: bounce the ${S.mode === "pat" ? "current pattern" : "song"} to a WAV, offline, with the same instruments (Ctrl+Alt+R). Shift+click: Save MP3 to project folder (slower: the studio renders it).`}>${S.exporting ? "…" : "⤓"}</button>
    </div>
    <div class="grp">
      <button onClick=${() => post("/api/undo")} disabled=${!S.project} data-hint="Undo the latest edit, whoever made it: you, Claude Code or another client (Ctrl+Z)">↶</button>
      <label class="tog" data-hint="Song mode: replay unchanged voices from earlier takes instead of running them again (PAT loops always do)"><input type="checkbox" checked=${S.cache} onChange=${(e: any) => { S.cache = e.target.checked; }}/>Cache</label>
    </div>
    ${S.mode === "pat" ? (() => {
      const lp = S.loop, cap = lp?.running ? lp.capUsd : loopCap(), spent = lp ? lp.spentUsd + (lp.running && r.running ? r.cost : 0) : 0, lpct = Math.min(100, (spent / cap) * 100);
      return showUsd(spent) && html`<button class="cpu loopcap" role="meter" aria-label="This loop's spend against its cap" aria-valuenow=${spent} aria-valuemin="0" aria-valuemax=${cap}
        onClick=${() => { const v = prompt("Spend cap for a PAT loop, in dollars: the loop stops when its repeats together reach it", cap.toFixed(2)); if (v != null && +v > 0) { S.capUsd = +v; paint(); } }}
        data-hint=${`This loop: $${spent.toFixed(4)} of its $${cap.toFixed(2)} spend cap, over every repeat (this repeat: $${r.cost.toFixed(4)} of the $${budget ?? "—"} run budget). Click to change the cap.`}>
        <span class="bars">${Array.from({ length: 10 }, (_, i) => html`<i class=${i * 10 < lpct ? (i >= 8 ? "hot" : "lit") : ""}></i>`)}</span>
        <span class="num"><small>this loop</small> $${spent.toFixed(2)}<small>/ $${cap.toFixed(2)}</small></span></button>`;
    })() : showUsd(r.cost) && html`<div class="cpu" role="meter" aria-label="Run cost against budget" aria-valuenow=${r.cost} aria-valuemin="0" aria-valuemax=${budget ?? 0}
      data-hint=${`Cost of the ${r.running ? "current" : "last"} run: $${r.cost.toFixed(4)} of the $${budget ?? "—"} run budget`}>
      <span class="bars">${Array.from({ length: 10 }, (_, i) => html`<i class=${i * 10 < pct ? (i >= 8 ? "hot" : "lit") : ""}></i>`)}</span>
      <span class="num">$${r.cost.toFixed(2)}<small>/ ${budget != null ? `$${Number(budget).toFixed(2)}` : "—"}</small></span></div>`}
    ${S.notice ? html`<button class="notice" role="status" onClick=${() => { S.notice = null; paint(); }} data-hint="Click to dismiss">${S.notice}</button>` : null}
    <button class=${`errs ${S.errors.length ? "bad" : "ok"}`} onClick=${() => { S.showErrors = !S.showErrors; paint(); }} aria-expanded=${S.showErrors} data-hint="Validation errors: click for path, message and fix">${S.errors.length ? `⚠ ${S.errors.length}` : "✓"}</button>
    ${wt.length ? html`<button class="paused" aria-live="polite" onClick=${openConnect} data-hint="The run is paused until the harness answers with voice_reply. Stop (Space) ends it. Click to connect a harness.">${waitFor(wt[0])}${wt.length > 1 ? ` · ${wt.length} voices` : ""}</button>`
    : html`<button class=${`harness${live ? " live" : ""}`} onClick=${openConnect} data-hint=${(h ? `Last outside edit: ${h.tool ?? h.type} ${h.summary ?? ""}. ` : "Edits and runs from Claude Code or any MCP client show up here. ") + "Click to connect a harness."}>${h ? `⇄ ${NAMES[h.source.slice(4)] ?? h.source.slice(4)} · ${h.type === "edit" ? "edit" : "run"} · ${ago(h.at)}` : "⇄ connect"}</button>`}
    <div id="hint" role="status" aria-live="polite">${hintText}</div>
  </header>`;
}

// ---- Connect a harness: writes the project-local MCP config + AGENTS.md for the chosen coding agent ----
const HARNESS_LIST: { id: string; name: string; desc: string }[] = [];
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setHint("Copied"), () => setHint("Copy failed: select the text and copy it by hand"));
async function connect(id: string) {
  S.connect.busy = id; paint();
  try {
    const r = await fetch("/api/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ harness: id }) }), j = await r.json();
    S.connect.res[id] = r.ok ? j : { error: j.error };
  } catch (e: any) { S.connect.res[id] = { error: e.message }; }
  S.connect.busy = null; paint();
}
export async function openConnect() {
  if (!HARNESS_LIST.length) HARNESS_LIST.push(...(await (await fetch("/api/harnesses")).json()));
  openWin("connect", 560, 520);
}
function Connect() {
  const c = S.connect;
  return html`<div class="connect">
    <p class="blurb">Pick the coding agent you use. Studio writes its project-local MCP settings (and AGENTS.md) next to ${S.file}; files that already exist are left alone.</p>
    ${HARNESS_LIST.map((x) => { const r = c.res[x.id]; return html`<div class="hrow" key=${x.id}>
      <div class="hhead"><span><b>${x.name}</b><span class="muted"> ${x.desc}</span></span>
        <button onClick=${() => connect(x.id)} disabled=${c.busy === x.id}>${c.busy === x.id ? "…" : r && !r.error ? "Set up again" : "Set up"}</button></div>
      ${r?.error ? html`<p class="bad">${r.error}</p>` : r ? html`
        ${r.wrote.length ? html`<p>Wrote ${r.wrote.map((f: string) => html`<code>${f}</code> `)}</p>` : null}
        ${r.skipped.length ? html`<p class="muted">Already there, skipped ${r.skipped.map((f: string) => html`<code>${f}</code> `)}</p>` : null}
        <p class="next"><span>Next: ${r.next}</span><button onClick=${() => copy(r.next)} aria-label="Copy the next step">Copy</button></p>
        ${r.snippet ? html`<div class="snip"><button onClick=${() => copy(r.snippet)} aria-label="Copy the snippet">Copy</button><pre>${r.snippet}</pre></div>` : null}` : null}
    </div>`; })}</div>`;
}

function Errors() {
  if (!S.showErrors) return null;
  return html`<div id="errors" role="dialog" aria-label="Validation errors">${S.errors.length ? html`<ul>${S.errors.map((x: any) => html`<li><code>${x.path || "/"}</code> ${x.message}<br/><span class="muted">fix: ${x.fix}</span></li>`)}</ul>` : html`<p class="muted">No validation errors.</p>`}</div>`;
}

function App() {
  return html`${Toolbar()}${Errors()}
    <main id="desk" onContextMenu=${(e: Event) => (e.target as HTMLElement).closest(".nocm") && e.preventDefault()}>
      ${S.wins.playlist.open ? Playlist() : html`<p class="desk-empty">F5 shows the Playlist.</p>`}
      ${SIDES.map(Dock)}
      ${Object.keys(S.wins).filter((k) => k !== "playlist" && S.wins[k].open && !S.wins[k].dock).map(Float)}${Drop()}
    </main>${Menu()}${Picker()}${SlotEditor()}${LoopPop()}`;
}

let hintText = "";
const DEFAULT_HINT = "Space play/stop · L pattern/song · Ctrl+Z undo · F5 playlist · F6 rack · F7 piano roll · F8 add channel · Alt+F8 browser · F9 mixer · F10 tracer · F11 monitor";
export const setHint = (t: string) => { if (t !== hintText) { hintText = t; paint(); } };

// one frame loop: render if something asked for it, then move what moves. It sleeps when nothing does, so an idle studio costs (almost) nothing
let dirty = false, awake = false, lastLive = 0; // lastLive: the last live event; meters take under 4 s to fall
const root = document.getElementById("app")!;
const wake = () => { if (!awake) { awake = true; requestAnimationFrame(frame); } };
export function paint() { dirty = true; wake(); }
function frame() {
  awake = false;
  if (!S.project) return;
  if (dirty) { dirty = false; document.title = `${S.project.name ?? S.file} — AgentLoops`; render(App(), root); reportView(); }
  tick();
  if (S.run.running || Date.now() - lastLive < 4000) wake(); else rest();
}

// ---- the playhead: interpolated from the last barrier's wall clock and the tempo, clamped at the next barrier (a stall) ----
let ptsMemo: any = {}, lastBeat = -1, lcdAt = 0;
function points(r: Run) {
  if (ptsMemo.p === S.project && ptsMemo.id === r.id) return ptsMemo.v;
  const ps: number[] = [];
  const add = (pat: any, s: number, len: number) => {
    if (!pat) return;
    for (const st of Object.values<number[]>(pat.steps ?? {})) st.forEach((v, i) => v && i * STEP < len && ps.push(s + i * STEP));
    for (const ns of Object.values<any[]>(pat.notes ?? {})) for (const n of ns) if (pos(n.start) < len) ps.push(s + pos(n.start));
    for (const ns of Object.values<any[]>(S.harmony?.[pat.id]?.follow ?? {})) for (const n of ns) if (n.start < len) ps.push(s + n.start);
    ps.push(s + len);
  };
  if (r.pattern) { const pat = (S.project.patterns ?? []).find((p: any) => p.id === r.pattern); add(pat, 0, patLen(pat)); }
  else for (const c of clipsOf()) add(c.p, c.s, c.l);
  ptsMemo = { p: S.project, id: r.id, v: ps.sort((a, b) => a - b) };
  return ptsMemo.v;
}
export function head() {
  const r: Run = S.run;
  if (!r.id) return { t: 0, stalled: false };
  if (!r.running || !r.pace) return { t: r.tick, stalled: false };
  const mpt = 60000 / r.pace / 96, t = r.tick + (Date.now() - r.at) / mpt, next = points(r).find((x: number) => x > r.tick) ?? r.tick;
  return { t: Math.min(t, next), stalled: t > next + 150 / mpt };
}
/** a meter's held peak: holds 1.5 s, then falls at half a meter per second */
function peak(m: any, now: number) { const t = now - m.pkAt; return t < 1500 ? m.pk : Math.max(0, m.pk - (t - 1500) / 2000); }
/** write only what changed: setting the same text or style again still costs the browser a layout */
const put = (el: HTMLElement | null, text: string) => { if (el && el.textContent !== text) el.textContent = text; };
const css = (el: HTMLElement, k: string, v: string) => { if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v); };
function tick() {
  const r: Run = S.run, { t, stalled } = head(), cp = curPattern(), { pat, rel } = relTick(r, t, { pat: cp?.id });
  if (r.id && r.running) autoscroll(r, r.pattern ? null : t, pat === cp?.id ? rel : null); // first: it reads the layout before the writes below
  document.querySelectorAll<HTMLElement>(".ph").forEach((el) => css(el, "--ph", String(el.classList.contains("pat") ? rel : t))); // on the playheads, not the root: that restyles the whole page
  document.body.classList.toggle("running", r.running);
  document.body.classList.toggle("stalled", stalled);
  document.body.classList.toggle("ph-here", !!r.id && pat === cp?.id);
  if (!r.running || Date.now() - lcdAt > 60) { // 15 times a second: new digits make the browser go through every layer of the page
    lcdAt = Date.now();
    put(document.getElementById("lcd-pos"), lcdPos(t));
    put(document.getElementById("lcd-time"), fmtT(r.start ? (r.end ?? (r.running ? Date.now() : r.start)) - r.start : 0));
  }
  const step = r.running && pat === cp?.id ? Math.floor(rel / STEP) : -1;
  const beat = r.running && r.pace ? Math.floor(t / 96) : -1; // metronome: a click per beat while the head moves, accent on the bar
  if (beat !== lastBeat) { if (beat >= 0 && !stalled) click(beat % 4 === 0); lastBeat = beat; }
  document.querySelectorAll<HTMLElement>(".leds i").forEach((el, i) => el.classList.toggle("on", i === step));
  for (const el of document.querySelectorAll<HTMLElement>(".meter[data-bus]")) { // decaying level, held peak
    const m = S.meters[el.dataset.bus!], now = Date.now(), raw = m ? m.lv * Math.exp(-(now - m.at) / 900) : 0, lv = raw < 0.015 ? 0 : raw, pk = m ? Math.max(lv, peak(m, now)) : 0, [a, b, c] = el.children as any;
    if (a) css(a, "height", `${(lv * 100).toFixed(1)}%`); if (b) css(b, "height", `${(lv * 86).toFixed(1)}%`); if (c) { css(c, "bottom", `calc(${(pk * 100).toFixed(1)}% - 2px)`); css(c, "opacity", pk > 0.02 ? "1" : "0"); }
  }
  const now = Date.now(); // hits (a voice starting, a frame reaching a bus) fade out over 900 ms; JS-driven so every frame and screenshot agrees
  document.querySelectorAll<HTMLElement>(".hit").forEach((el) => css(el, "opacity", Math.max(0, 1 - (now - +el.dataset.t!) / 900).toFixed(2)));
  const busy = stalled ? [...new Set([...r.voices.values()].filter((v: any) => v.status === "running" || v.status === "waiting").map((v: any) => chName(v.channel)))] : [];
  document.querySelectorAll<HTMLElement>(".ph-tag").forEach((el) => put(el, busy.length ? `⏳ ${busy.join(", ")}…` : ""));
}

// ---- shared with the agent: studio_view reads this, studio_focus moves it ----
let lastView = "";
function reportView() {
  const v = { panel: WINS[S.panel]?.panel ?? null, pattern: curPattern()?.id ?? null, channel: selChannel() ?? null, voice: S.voice,
    selection: S.voice != null ? `voice:${S.voice}` : S.channel ? `channel:${S.channel}` : S.pattern ? `pattern:${S.pattern}` : null,
    windows: Object.keys(WINS).filter(shown).map((k) => WINS[k].panel) };
  const j = JSON.stringify(v);
  if (j === lastView) return;
  lastView = j; fetch("/api/view", { method: "POST", headers: { "content-type": "application/json" }, body: j }).catch(() => {});
}
function showFocus(f: any) {
  if (f.pattern) S.pattern = f.pattern;
  if (f.channel) S.channel = f.channel;
  if (f.voice != null) S.voice = f.voice;
  if (f.bus) { S.monitorBus = f.bus; S.monTab = f.bus === "master" ? "master" : "bus"; }
  const panel = f.panel ?? (f.voice != null ? "tracer" : f.bus ? "mixer" : f.channel ? "pianoroll" : f.pattern ? "rack" : null);
  const id = Object.keys(WINS).find((k) => WINS[k].panel === panel);
  if (id) toggleWin(id, true);
  const ids = [f.channel && `ch:${f.channel}`, f.pattern && `pat:${f.pattern}`, f.bus && `bus:${f.bus}`, f.voice != null && `voice:${f.voice}`].filter(Boolean) as string[];
  for (const x of ids) S.flash.add(x);
  paint();
  requestAnimationFrame(() => requestAnimationFrame(() => { // after the repaint
    const el = id ? document.getElementById(id) : null;
    el?.classList.add("flash"); el?.focus({ preventScroll: true });
    if (f.voice != null) document.querySelector(`[data-k="v:${f.voice}"]`)?.scrollIntoView({ block: "nearest" });
    setTimeout(() => { for (const x of ids) S.flash.delete(x); el?.classList.remove("flash"); paint(); }, 1500);
  }));
}

// ---- wiring ----
const hintOf = (ev: Event) => setHint((ev.target as HTMLElement).closest?.<HTMLElement>("[data-hint]")?.dataset.hint ?? DEFAULT_HINT);
document.addEventListener("mouseover", hintOf);
document.addEventListener("focusin", hintOf);
addEventListener("resize", paint); // the Playlist and the docks fit the window
document.addEventListener("keydown", (ev) => {
  const t = ev.target as HTMLElement;
  if (KEYS[ev.key] && !ev.ctrlKey && !ev.altKey) { ev.preventDefault(); return toggleWin(KEYS[ev.key]); }
  if (ev.key === "F8") { ev.preventDefault(); return ev.altKey ? toggleWin("browser") : openPicker("gen"); }
  if (t.closest("input, select, textarea, [contenteditable]")) return;
  if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "z") { ev.preventDefault(); return void post("/api/undo"); }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === " " && !t.closest("button")) { ev.preventDefault(); play(); }
  else if ((ev.key === "r" || ev.key === "R") && ev.ctrlKey && ev.altKey) { ev.preventDefault(); exportAudio(ev.shiftKey); }
  else if (ev.key === "l" || ev.key === "L") { S.mode = S.mode === "pat" ? "song" : "pat"; paint(); }
  else if (ev.key === "Escape") { Object.assign(S, { showErrors: false, menu: null, picker: null, slotEd: null, pop2: null }); paint(); }
});
// a click outside closes the open menu, picker or popover (capture phase: before the click can open the next one)
document.addEventListener("pointerdown", (e) => {
  if ((e.target as HTMLElement).closest?.(".menu, .picker, .pop2") || !(S.menu || S.picker || S.slotEd || S.pop2)) return;
  Object.assign(S, { menu: null, picker: null, slotEd: null, pop2: null }); paint();
}, true);
setInterval(() => S.project && paint(), 1000); // "3s ago" labels

// ?export=<id>: a headless browser opened by the host only renders that export (no state, no SSE, no windows) and never goes on to boot the studio
const xq = new URLSearchParams(location.search), xid = xq.get("export");
if (xid) {
  await hostExport({ id: xid, arrangement: xq.get("arrangement") ?? undefined, pattern: xq.get("pattern") ?? undefined, stems: xq.get("stems") === "1" });
  await new Promise(() => {});
}

const boot = JSON.parse(document.getElementById("boot")?.textContent ?? "null") ?? await (await fetch("/api/state")).json();
await loadCatalog();
setState(boot, false);
loadWins();
for (const e of boot.events ?? []) onEvent(e, false);
if (S.run.running && !boot.running) S.run.running = false; // the log ended mid-run (studio restarted)
hintText = DEFAULT_HINT;
paint();
const es = new EventSource("/api/events");
es.addEventListener("state", (m) => { setState(JSON.parse(m.data), true); paint(); });
es.addEventListener("event", (m) => { onEvent(JSON.parse(m.data), true); paint(); });
es.addEventListener("focus", (m) => showFocus(JSON.parse(m.data)));
es.addEventListener("export", (m) => { // audio_export: answer at once so the host knows this tab is rendering
  const x = JSON.parse(m.data);
  fetch(`/api/export/${x.id}/ack`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  S.notice = "Rendering audio for the agent…"; paint();
  hostExport(x).finally(() => { S.notice = "Audio rendered for the agent"; paint(); });
});
es.addEventListener("export-cancel", (m) => { cancelled.add(JSON.parse(m.data).id); });
es.addEventListener("loop", (m) => { S.loop = JSON.parse(m.data); paint(); });
