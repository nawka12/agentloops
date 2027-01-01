// Playlist, Channel Rack, Piano Roll, Mixer, Tracer and Monitor, with FL's mouse grammar:
// left-click draws or places, right-click deletes, drag moves, the right edge resizes, Shift+drag box-selects, the wheel turns knobs. One drag = one patch = one undo step.
import { wdiff } from "./diff.ts";
import { BAR, STEP, S, audible, bpm, chColor, playing, chName, seek, curPattern, fl, html, middle, noteKey, paint, patLen, pitchName, patch, pos, posStr, ptr, relTick, setHint, showUsd, toggleWin, waitFor, waiting, winMenu } from "./main.ts";
import { type Wave, waveOf } from "./sound.ts";
import { ChordBar, SEND_MODES, addBus, addPreset, busMenu, busOf, cat, cloneChannel, deleteChannel, dragData, dropOk, insertProc, makeUnique, menu, moveSlot, newPattern, openChannel, openLoop, openPicker, splitClip, removeSlot, renameChannel, toggleSend } from "./make.ts";

const loopTxt = (lp: any) => (lp ? `⟳${lp.until ? ` until ${lp.until}` : ""}${lp.max ? ` · max ${lp.max}` : ""}` : "");
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const on = (mv: (e: PointerEvent) => void, up: (e: PointerEvent) => void) => {
  const u = (e: PointerEvent) => { removeEventListener("pointermove", mv); removeEventListener("pointerup", u); up(e); };
  addEventListener("pointermove", mv); addEventListener("pointerup", u);
};
const timers: Record<string, any> = {};
/** run `fn` once the gesture (wheel ticks) settles: one edit per gesture */
const later = (k: string, fn: () => void, ms = 450) => { clearTimeout(timers[k]); timers[k] = setTimeout(fn, ms); };
const recentHit = (v: any) => v.startAt && Date.now() - v.startAt < 1500;
/** voices of the current run, by channel, keyed to their pattern-relative tick */
function liveVoices(patId: string) {
  const out: any[] = [];
  for (const v of S.run.voices.values()) { if (v.tick == null) continue; const { pat, rel } = relTick(S.run, v.tick, { pat: patId, ch: v.channel }); if (pat === patId) out.push({ ...v, rel }); }
  return out;
}
/** the latest output line of a note: live from this session's runs, else from the latest take */
const preview = (patId: string, ch: string, key: number, rel: number) =>
  S.preview.get(noteKey(patId, ch, key, rel)) ?? (S.latest?.voices ?? []).findLast((v: any) => v.channel === ch && v.key === key && v.status === "done")?.text;

// ---- Playlist: the background window. Clips, loop markers, output previews, playhead ----
const PL = { label: 112 };
const ROW = ["#7c3571", "#5c6f7e", "#557a5f", "#476e6b", "#7b556c", "#5a5f80", "#80655c", "#6d5f56", "#6e5086", "#507873", "#806a59", "#776c53", "#535b82"]; // a row's color, by its number, unless its channel has one
/** horizontal zoom (Ctrl+wheel): pixels per bar in the Playlist, per step in the Piano Roll */
const Z = { pl: 132, pr: 30 }, ppl = () => Z.pl / 384; // 384 = BAR (a literal: main.ts is still initializing when this module runs)
const zoom = (k: "pl" | "pr", lo: number, hi: number) => (e: WheelEvent) => { if (!e.ctrlKey) return; e.preventDefault(); Z[k] = clamp(Math.round(Z[k] * (e.deltaY < 0 ? 1.15 : 1 / 1.15)), lo, hi); paint(); };
// ---- autoscroll: while playing, a view turns the page when the playhead runs out of it. Scrolling away from the playhead stops that; scrolling back to it, or Play, starts it again ----
const views: Record<string, { el: HTMLElement; run: string; left: number; on: boolean }> = {};
let held = false; // a button is down: a page turn would move what is being dragged
for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) addEventListener(t, (e) => { held = e.buttons !== 0; }, true);
/** each frame of run `r`: the playhead's tick in the Playlist and in the piano roll's pattern, null where it is not */
export function autoscroll(r: any, song: number | null, pat: number | null) {
  if (held) return;
  for (const [sel, x, label] of [[".pl-scroll", song == null ? null : song * ppl(), PL.label], [".pr-scroll", pat == null ? null : pat / STEP * Z.pr, PR.label]] as const) {
    const el = x == null ? null : document.querySelector<HTMLElement>(sel), was = views[sel];
    if (x == null || !el) continue;
    const w = el.clientWidth - label, at = x - el.scrollLeft, out = at < 0 || at > w;
    const on = was?.el !== el || (was.run !== r.id && !(r.repeat > 1)) ? true : was.left !== el.scrollLeft ? !out : was.on; // a new view or play (a PAT repeat is not one), the user's scroll, or as before
    if (on && out) el.scrollLeft = x < w ? 0 : x - 32;
    views[sel] = { el, run: r.id, left: el.scrollLeft, on };
  }
}
let placed: any = {}; // the clips with their patterns, looked up once per version of the song: every note of a run asks
export const clipsOf = (): any[] => {
  if (placed.p === S.project) return placed.v;
  const a = S.project?.arrangements?.[0], pats: any[] = S.project?.patterns ?? [];
  placed = { p: S.project, v: (a?.clips ?? []).map((c: any, j: number) => { const p = pats.find((x) => x.id === c.ref); return { ...c, j, p, s: pos(c.start ?? 0), l: c.len ?? patLen(p), track: c.track ?? 0 }; }) };
  return placed.v;
};
let minis: any = {};
/** what a clip of this pattern draws, by the channels it plays, x in ticks: an SVG path of their notes (y in keys), or the waveforms of a `sample` channel's files, each where its note starts.
 *  A gated one is an instrument made from files: it keeps its notes. `art` is drawn once and reused, so a repaint skips it; worked out again only when the song or its tempo changes, or a file has loaded. */
function mini(pat: any): Map<string, { box: string; art: any }> {
  if (minis.p !== S.project || minis.bpm !== bpm()) minis = { p: S.project, bpm: bpm(), m: new Map() };
  if (!pat) return new Map();
  if (!minis.m.has(pat.id)) minis.m.set(pat.id, new Map((S.project.channels ?? []).flatMap((ch: any) => {
    const ns = pianoNotes(pat, ch), ks = ns.map((n: any) => n.key), lo = Math.min(...ks), hi = Math.max(...ks), pad = Math.max(2, (12 - (hi - lo)) / 2); // an octave at least, so one held note is a line in the middle
    if (!ns.length) return [];
    const ws: (Wave | null)[] = ch.sound === "sample" && !ch.gate ? ns.map((n: any) => waveOf(S.sampleUrls?.[ch.id], n.key, () => { minis = {}; paint(); })) : [];
    if (ws.length && ws.every(Boolean)) return [[ch.id, { box: `0 -105 ${patLen(pat)} 210`, art: ws.map((w, i) => html`<path class="wv" d=${w!.d}
      transform=${`translate(${ns[i].s} 0) scale(${(w!.secs * bpm() * 96) / 60 / w!.bins} ${Math.min(1, 0.5 + (ns[i].n.vel ?? 0.5))})`} />`) }]]; // a soft note is a smaller wave
    return [[ch.id, { box: `0 ${-hi - pad} ${patLen(pat)} ${hi - lo + 2 * pad}`, art: html`<path d=${ns.map((n: any) => `M${n.s} ${-n.key}h${n.len - Math.min(8, n.len / 4)}`).join("")} />` }]]; // the gap keeps repeated notes apart
  })));
  return minis.m.get(pat.id);
}
const meets = (a: any, b: any) => a.s < b.s + b.l && b.s < a.s + a.l;
/** a row's clips with their share of its height: clips that play at the same time split it */
function lanes(cs: any[]) {
  const ends: number[] = [], at = [...cs].sort((a, b) => a.s - b.s).map((c) => { let k = ends.findIndex((e) => e <= c.s); if (k < 0) k = ends.length; ends[k] = c.s + c.l; return { c, k }; });
  return at.map(({ c, k }) => (at.some((o) => o.c !== c && meets(o.c, c)) ? { c, k, n: ends.length } : { c, k: 0, n: 1 }));
}
/** the file's `track` for a clip: the one it has if nothing else plays there then, else the first that is free (rows are instruments; tracks keep layered clips apart in the score) */
const freeTrack = (c: any) => { const busy = new Set(clipsOf().filter((o: any) => o.j !== c.j && meets(o, c)).map((o: any) => o.track)); let t = c.track; if (busy.has(t)) for (t = 0; busy.has(t);) t++; return t; };
let pl: any = null; // clip drag in progress
function plDown(ev: PointerEvent) {
  const grid = (ev.currentTarget as HTMLElement), x = ev.clientX - grid.getBoundingClientRect().left;
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".clip"), clips = clipsOf(), ai = 0, a = S.project.arrangements?.[0];
  const tick = Math.max(0, Math.round(x / ppl() / 96 - 0.5) * 96);
  if (!el) {
    if (ev.button !== 0) return;
    const pat = curPattern();
    if (!pat) return;
    const n = { s: tick, l: patLen(pat), track: 0 };
    if (clips.some((c: any) => c.ref === pat.id && tick >= c.s && tick < c.s + c.l)) return setHint(`${pat.name ?? pat.id} already plays here`); // a row its instrument rests in is not an empty spot
    const clip = { type: "pattern", ref: pat.id, track: freeTrack(n), start: posStr(tick) };
    return patch(a ? [{ op: "add", path: `/arrangements/${ai}/clips${a.clips ? "/-" : ""}`, value: a.clips ? clip : [clip] }]
      : [{ op: "add", path: "/arrangements", value: [{ id: "main", name: "Main", tracks: [{ name: "Track 1" }], clips: [clip] }] }], `placed ${pat.id} at ${clip.start}`);
  }
  const c = clips[+el.dataset.j!];
  if (ev.button === 2) return clipMenuAt(ev, c) ? undefined : patch([{ op: "remove", path: `/arrangements/${ai}/clips/${c.j}` }], `deleted clip ${c.ref} at ${posStr(c.s)}`);
  if (ev.button !== 0) return;
  ev.preventDefault();
  const edge = ev.clientX > el.getBoundingClientRect().right - 8;
  pl = { j: c.j, mode: edge ? "size" : "move", x0: ev.clientX, dt: 0 };
  on((e) => { pl.dt = Math.round((e.clientX - pl.x0) / ppl() / (edge ? STEP : 96)) * (edge ? STEP : 96); paint(); }, () => {
    const d = pl; pl = null; paint();
    if (!d.dt) return;
    const base = `/arrangements/${ai}/clips/${c.j}`;
    if (d.mode === "size") return patch([{ op: "add", path: `${base}/len`, value: Math.max(STEP, c.l + d.dt) }], `resized clip ${c.ref} to ${Math.max(STEP, c.l + d.dt) / STEP} steps`);
    const s = Math.max(0, c.s + d.dt), t = freeTrack({ ...c, s });
    patch([{ op: "add", path: `${base}/start`, value: posStr(s) }, ...(t === c.track ? [] : [{ op: "add", path: `${base}/track`, value: t }])], `moved clip ${c.ref} to ${posStr(s)}`);
  });
}
/** right-click opens the clip's menu on its title, and anywhere on a clip of several instruments (where a plain delete would take the other rows with it) */
const clipMenuAt = (e: MouseEvent, c: any) => !!(e.target as HTMLElement).closest(".clip header") || mini(c.p).size > 1;
/** the person's notes on the timeline (arrangement markers); `j` is the index in the file, bad ones are skipped */
const markersOf = () => (Array.isArray(S.project?.arrangements?.[0]?.markers) ? S.project.arrangements[0].markers : [])
  .map((m: any, j: number) => ({ j, t: pos(m?.at), text: String(m?.text ?? "") })).filter((m: any) => m.text && m.t != null);
const editMarker = (m: any) => {
  const v = prompt(`Marker at ${posStr(m.t)}: new text (empty deletes it)`, m.text);
  if (v == null) return;
  const text = v.trim(), at = `/arrangements/0/markers/${m.j}`;
  patch(text ? [{ op: "add", path: `${at}/text`, value: text }] : [{ op: "remove", path: at }], text ? `edited marker at ${posStr(m.t)}` : `deleted marker at ${posStr(m.t)}`);
};
const delMarker = (m: any) => patch([{ op: "remove", path: `/arrangements/0/markers/${m.j}` }], `deleted marker at ${posStr(m.t)}`);
function rulerMenu(e: MouseEvent) {
  const a = S.project.arrangements?.[0];
  if (!a) return;
  const t = Math.floor((e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left) / ppl() / 96) * 96, at = posStr(Math.max(0, t));
  menu(e, [{ label: `Add marker at ${at}`, hint: "A note for the music agent, shown on the timeline", act: () => {
    const v = prompt(`Marker at ${at}: what should change here?`)?.trim();
    if (!v) return;
    patch([{ op: "add", path: `/arrangements/0/markers${a.markers ? "/-" : ""}`, value: a.markers ? { at, text: v } : [{ at, text: v }] }], `added marker at ${at}`);
  } }]);
}
/** a click on the empty ruler: song position at the start of the bar under the cursor */
function rulerClick(e: MouseEvent) {
  if (!S.project.arrangements?.[0] || (e.target as HTMLElement).closest(".marker")) return;
  seek(Math.max(0, Math.floor((e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left) / Z.pl)) * BAR);
}
export function Playlist() {
  const mid = middle(), a = S.project.arrangements?.[0], r = S.run, songRun = r.id && !r.pattern, marks = a ? markersOf() : [], chs: any[] = S.project.channels ?? [];
  const clips = clipsOf().map((c: any) => (pl?.j !== c.j ? c : pl.mode === "move" ? { ...c, s: Math.max(0, c.s + pl.dt) } : { ...c, l: Math.max(STEP, c.l + pl.dt) }));
  const nBars = Math.max(8, Math.ceil((mid.w - PL.label) / Z.pl), ...clips.map((c: any) => Math.ceil((c.s + c.l) / BAR) + 2));
  // a row per channel, then blank ones to the bottom of the window (the first holds clips that play nothing yet); rows shrink to fit more instruments
  const view = mid.h - 70, nRows = Math.max(chs.length + 1, Math.ceil(view / 64)), rh = clamp(Math.floor(view / nRows), 40, 64), H = nRows * rh;
  const parts: { r: number; k: number; n: number; ch?: any }[][] = clips.map(() => []);
  [...chs, undefined].forEach((ch, r) => lanes(clips.filter((c: any) => (ch ? mini(c.p).has(ch.id) : !mini(c.p).size))).forEach(({ c, k, n }) => parts[c.j].push({ r, k, n, ch })));
  const live = (c: any) => r.running && songRun && r.tick >= c.s && r.tick < c.s + c.l, on = new Set(clips.filter(live).flatMap((c: any) => parts[c.j].map((p) => p.r)));
  const color = (i: number) => (chs[i]?.color ? `color-mix(in srgb, ${chs[i].color} 45%, #2c363d)` : ROW[i % ROW.length]);
  const played = new Set(chs.filter((x) => !x.generator || (x.sound && x.generator.plugin === "script")).map((x) => x.id)); // instruments: their notes say it all
  const lines = (c: any, ch: string, n: number): string[] => { // the agent waveform: the channel's latest output lines in this clip
    if (played.has(ch)) return [];
    const ks = [...S.preview.entries()].filter(([k]) => k.startsWith(`${c.ref}|${ch}|`)).map(([, t]) => t);
    return (ks.length ? ks : (S.latest?.voices ?? []).filter((v: any) => v.status === "done" && v.text && v.channel === ch).map((v: any) => String(v.text))).slice(-n);
  };
  return html`<section id="playlist" class=${`playlist${S.panel === "playlist" ? " front" : ""}`} tabindex="-1" aria-label="Playlist, F5" onPointerDown=${() => { S.panel = "playlist"; }}>
    <header class="pl-head" onContextMenu=${(e: MouseEvent) => winMenu(e, "playlist")}><b>Playlist</b><span class="sub">${a?.name ?? a?.id ?? "no arrangement yet"} · paint with <i>${curPattern()?.name ?? "—"}</i></span><kbd>F5</kbd></header>
    <div class="pl-scroll" onWheel=${zoom("pl", 40, 640)}>
      <div class="pl-labels">${Array.from({ length: nRows }, (_, i) => html`<div class=${`tlabel${on.has(i) ? " on" : ""}${chs[i] ? fl(`ch:${chs[i].id}`) : " blank"}`} style=${`height:${rh}px;--tc:${color(i)}`}>${chs[i] ? html`<span data-hint=${chName(chs[i].id)}>${chName(chs[i].id)}</span>${Led(chs[i], i)}` : null}</div>`)}</div>
      <div class="pl-main" style=${`width:${nBars * Z.pl}px;--plppt:${ppl()}`}>
        <div class="ruler pl-ruler" style=${`--bw:${Z.pl}px`} onClick=${rulerClick} onContextMenu=${rulerMenu} data-hint=${a ? "Click: play from this bar. Right-click: add a marker." : undefined}>${Array.from({ length: nBars }, (_, i) => html`<span>${i + 1}</span>`)}
          ${a ? html`<i class="songpos" style=${`left:${S.from * ppl()}px`} data-hint=${`Song position: Play starts here (bar ${Math.floor(S.from / BAR) + 1}). Click the ruler to move it.`}></i>` : null}
          ${marks.map((m: any) => html`<button class="marker" style=${`left:${m.t * ppl()}px`} onClick=${() => editMarker(m)}
            onContextMenu=${(e: MouseEvent) => menu(e, [{ label: "Edit…", act: () => editMarker(m) }, "-", { label: "Delete marker", danger: true, act: () => delMarker(m) }])}
            data-hint=${`Marker at ${posStr(m.t)}: ${m.text}. Click to edit, right-click to delete.`}>${m.text}</button>`)}
          ${songRun ? html`<i class="ph song ph-head" aria-hidden="true"></i>` : null}</div>
        <div class=${`pl-grid nocm${fl("arr")}`} style=${`--bw:${Z.pl}px;--th:${rh}px;height:${H}px`} onPointerDown=${plDown}
          data-hint="Click an empty spot to place the selected pattern. Drag a clip to move it, its right edge to resize, right-click for more. Ctrl+scroll zooms.">
          ${clips.map((c: any) => {
            const lp = c.loop ?? c.p?.loop, ps = parts[c.j], same = clips.filter((o: any) => o.ref === c.ref).length, all = ps.length > 1 ? ` (all ${ps.length} instruments)` : "";
            return html`<div class="clip-rows" onContextMenu=${(e: MouseEvent) => clipMenuAt(e, c) && menu(e, [
                { label: "Make unique", hint: "Copy the pattern and point this clip at the copy, so editing it leaves the other clips alone", act: () => makeUnique(c.j) },
                ...(ps.length > 1 ? [{ label: `Split by instrument${same > 1 ? ` (all ${same} clips)` : ""}`, hint: "Give each instrument its own clips, to move, resize and delete by themselves", act: () => splitClip(c.ref) }] : []),
                { label: "Loop settings…", hint: "This clip's own loop: max passes and until", act: () => openLoop(e, "clip", c.j) }, "-",
                { label: `Delete clip${all}`, danger: true, act: () => patch([{ op: "remove", path: `/arrangements/0/clips/${c.j}` }], `deleted clip ${c.ref} at ${posStr(c.s)}`) }])}
              data-hint=${`Clip ${c.p?.name ?? c.ref} at ${posStr(c.s)}, ${c.l / STEP} steps${lp ? `, loops ${loopTxt(lp)}` : ""}. Drag to move${all}, right edge to resize, right-click to ${all ? "open its menu" : "delete, right-click the title for more"}.`}>${ps.map(({ r: row, k, n, ch }) => {
              const h = (rh - 1) / n, m = ch && mini(c.p).get(ch.id), txt = ch ? lines(c, ch.id, Math.max(1, Math.floor((h - 16) / 12))) : [];
              return html`<div class=${`clip${live(c) ? " live" : ""}${pl?.j === c.j ? " drag" : ""}${n > 1 ? " split" : ""}${ch && !audible(ch.id) ? " quiet" : ""}${fl(`pat:${c.ref}`)}`} data-j=${c.j} style=${`left:${c.s * ppl()}px;width:${c.l * ppl()}px;top:${row * rh + k * h}px;height:${h}px;--tc:${color(row)};--c:${ch ? chColor(ch.id) : ""}`}>
                <header>${c.p?.name ?? c.ref}<span class="loop">${loopTxt(lp)}</span></header>
                <div class="body">
                  ${m ? html`<svg class="mini" viewBox=${m.box} preserveAspectRatio="none" aria-hidden="true" style=${`width:${patLen(c.p) * ppl()}px`}>${m.art}</svg>` : null}
                  ${txt.length ? html`<div class="wave">${txt.map((t) => html`<span>${t}</span>`)}</div>` : null}</div></div>`;
            })}</div>`;
          })}
          ${S.from ? html`<i class="mk-line pos-line" style=${`left:${S.from * ppl()}px`} aria-hidden="true"></i>` : null}
          ${marks.map((m: any) => html`<i class="mk-line" style=${`left:${m.t * ppl()}px`} aria-hidden="true"></i>`)}
          ${songRun ? html`<div class="ph song" aria-hidden="true"><span class="ph-tag"></span></div>` : null}
        </div>
      </div>
    </div></section>`;
}

// ---- Channel Rack: mute LED, pan and volume knobs, name, steps grouped by beat, mixer target ----
let sp: any = null; // step paint in progress: {ch, val, arr}
const target: Record<string, string> = {};
export const selChannel = () => {
  const pat = curPattern(), chs: any[] = S.project?.channels ?? [];
  if (chs.some((c) => c.id === S.channel)) return S.channel;
  return chs.find((c) => pat?.notes?.[c.id] || pat?.steps?.[c.id] || pat?.follow?.[c.id])?.id ?? chs[0]?.id;
};
// ---- FL's knobs and faders: a channel's volume (`gain`) and its `mix` pan, reverb and delay. Wheel, vertical drag or arrow keys; one gesture = one patch ----
const FIELD: Record<string, { name: string; lo: number; hi: number; def?: number; text: (v?: number) => string }> = {
  gain: { name: "Volume", lo: 0, hi: 1, def: 1, text: (v = 1) => `${Math.round(v * 100)}%` },
  pan: { name: "Pan", lo: -1, hi: 1, def: 0, text: (v = 0) => (v ? `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? "left" : "right"}` : "centre") },
  reverb: { name: "Reverb", lo: 0, hi: 1, text: (v) => (v == null ? "auto" : `${Math.round(v * 100)}%`) }, // unset: the sound's own reverb
  delay: { name: "Delay", lo: 0, hi: 1, def: 0, text: (v = 0) => `${Math.round(v * 100)}%` },
};
const draft: Record<string, number> = {}; // the value while a gesture settles, shared by every control of the same field
const val = (c: any, k: string) => (k === "gain" ? c.gain : c.mix?.[k]);
/** ops that set channel field k to v, or remove it (and a `mix` it leaves empty) when v is undefined */
function fieldOps(ci: number, c: any, k: string, v?: number) {
  const base = `/channels/${ci}`;
  if (k === "gain") return v === undefined ? (c.gain == null ? [] : [{ op: "remove", path: `${base}/gain` }]) : [{ op: "add", path: `${base}/gain`, value: v }];
  if (v === undefined) return c.mix?.[k] == null ? [] : [{ op: "remove", path: Object.keys(c.mix).length === 1 ? `${base}/mix` : `${base}/mix/${k}` }];
  return [{ op: "add", path: c.mix ? `${base}/mix/${k}` : `${base}/mix`, value: c.mix ? v : { [k]: v } }];
}
/** the value, text and handlers of one control; `px` is the drag length for the whole range */
function dial(c: any, k: string, px = 120) {
  const f = FIELD[k], key = `${c.id}:${k}`, v = draft[key] ?? val(c, k), eff = v ?? f.def, txt = f.text(eff);
  const done = (n?: number) => {
    const chs: any[] = S.project.channels, ci = chs.findIndex((x) => x.id === c.id), w = n === f.def ? undefined : n;
    patch(ci >= 0 && w !== val(chs[ci], k) ? fieldOps(ci, chs[ci], k, w) : [], `${f.name.toLowerCase()} ${f.text(n)} on ${c.id}`).then(() => { delete draft[key]; paint(); });
  };
  const set = (n: number) => { draft[key] = Math.round(clamp(n, f.lo, f.hi) * 100) / 100; paint(); };
  const bump = (d: number) => { set((draft[key] ?? eff ?? f.lo) + d); later(`d:${key}`, () => done(draft[key])); };
  return { frac: ((eff ?? f.lo) - f.lo) / (f.hi - f.lo), txt, props: {
    tabindex: 0, role: "slider", "aria-label": `${c.name ?? c.id} ${f.name.toLowerCase()}`, "aria-valuemin": f.lo, "aria-valuemax": f.hi, "aria-valuenow": eff ?? f.lo, "aria-valuetext": txt,
    "data-hint": `${f.name} ${txt}. Drag or scroll to change, double-click to reset.`,
    onWheel: (e: WheelEvent) => { e.preventDefault(); bump(e.deltaY < 0 ? 0.05 : -0.05); },
    onKeyDown: (e: KeyboardEvent) => { const d = ({ ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05 } as any)[e.key]; if (d) { e.preventDefault(); bump(d); } },
    onDblClick: () => { clearTimeout(timers[`d:${key}`]); done(undefined); },
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault(); (e.currentTarget as HTMLElement).focus();
      const y0 = e.clientY, v0 = eff ?? f.lo; let moved = false;
      on((m) => { moved = true; set(v0 + ((y0 - m.clientY) / px) * (f.hi - f.lo)); }, () => moved && done(draft[key]));
    },
  } };
}
const Knob = (c: any, k: string) => { const d = dial(c, k); return html`<span class="knob" ...${d.props} style=${`--a:${-135 + d.frac * 270}deg`}><i></i></span>`; };
const Fader = (c: any) => { const d = dial(c, "gain", 100); return html`<div class="fader" ...${d.props} style=${`--v:${d.frac}`}><i></i></div>`; };
/** the notes a channel plays by following the pattern's chords (worked out by the server) */
const followed = (pat: any, ch: string): any[] => S.harmony?.[pat.id]?.follow[ch] ?? [];
const stepsOf = (pat: any, ch: string) => Array.from({ length: pat.lengthSteps ?? 16 }, (_, j) => (pat.steps?.[ch]?.[j] ? 1 : 0));
function commitSteps(pat: any, ch: string, arr: number[], summary: string) {
  const pi = S.project.patterns.indexOf(pat);
  patch(pat.steps ? [{ op: "add", path: `/patterns/${pi}/steps/${ptr(ch)}`, value: arr }] : [{ op: "add", path: `/patterns/${pi}/steps`, value: { [ch]: arr } }], summary);
}
function stepDown(ev: PointerEvent, pat: any, ch: string, i: number) {
  if (ev.button !== 0 && ev.button !== 2) return;
  ev.preventDefault();
  const orig = stepsOf(pat, ch);
  sp = { ch, val: ev.button === 0 ? 1 : 0, arr: [...orig] }; sp.arr[i] = sp.val; paint();
  on(() => {}, () => {
    const d = sp; sp = null; paint();
    const n = d.arr.filter((v: number, j: number) => v !== orig[j]).length;
    if (n) commitSteps(pat, ch, d.arr, `${d.val ? "set" : "cleared"} ${n} step${n > 1 ? "s" : ""} of ${ch} in ${pat.id}`);
  });
}
function toggleFlag(ci: number, c: any, k: "mute" | "solo", exclusive = false) {
  const ops: any[] = [{ op: "add", path: `/channels/${ci}/${k}`, value: !c[k] }];
  if (exclusive && !c[k]) (S.project.channels as any[]).forEach((o, j) => j !== ci && o.solo && ops.push({ op: "add", path: `/channels/${j}/solo`, value: false }));
  patch(ops, `${c[k] ? "un" : ""}${k}d ${c.id}`);
}
/** a channel's mute light, in the rack and on its Playlist row */
const Led = (c: any, ci: number) => html`<button class=${`led${audible(c.id) ? " lit" : ""}${c.solo ? " solo" : ""}`} aria-pressed=${!c.mute} aria-label=${`${c.name ?? c.id}: ${c.mute ? "muted" : "on"}${c.solo ? ", solo" : ""}`}
        onClick=${(e: MouseEvent) => toggleFlag(ci, c, e.ctrlKey || e.metaKey ? "solo" : "mute", true)}
        data-hint=${`${c.mute ? "Muted" : "On"}${c.solo ? " · solo" : ""}. Click to ${c.mute ? "unmute" : "mute"}, Ctrl+click to ${c.solo ? "unsolo" : "solo"} (only soloed channels play).`}></button>`;
export function Rack() {
  const pat = curPattern(), chs: any[] = S.project.channels ?? [];
  if (!pat) return html`<p class="empty-note">No patterns yet. <button onClick=${newPattern}>+ New pattern</button></p>`;
  const n = pat.lengthSteps ?? 16, sel = selChannel(), voices = liveVoices(pat.id);
  const buses = [...(S.project.mixer?.buses ?? []).map((b: any) => b.id), "master"];
  const groups = (cells: any[]) => Array.from({ length: Math.ceil(n / 4) }, (_, g) => html`<span class=${`beat${g % 2 ? " odd" : ""}`}>${cells.slice(g * 4, g * 4 + 4)}</span>`);
  const rows = chs.map((c, ci) => {
    const steps = sp?.ch === c.id ? sp.arr : stepsOf(pat, c.id), starts = new Set([...(pat.notes?.[c.id] ?? []), ...followed(pat, c.id)].map((x: any) => Math.floor((pos(x.start) % (n * STEP)) / STEP)));
    const hits = new Map<number, any>(); for (const v of voices) if (v.channel === c.id) hits.set(Math.floor(v.rel / STEP), v);
    const out = target[c.id] ?? c.output ?? "master", bi = buses.indexOf(out);
    const cells = steps.map((on: number, i: number) => {
      const v = hits.get(i);
      return html`<button class=${`step${on ? " on" : ""}${starts.has(i) ? " starts" : ""}${v && (v.status === "running" || v.status === "waiting") ? " live" : ""}`} aria-pressed=${!!on} aria-label=${`${c.name ?? c.id} step ${i + 1}`}
        onPointerDown=${(e: PointerEvent) => stepDown(e, pat, c.id, i)} onPointerEnter=${() => { if (sp?.ch === c.id && sp.arr[i] !== sp.val) { sp.arr[i] = sp.val; paint(); } }}
        onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); const a = stepsOf(pat, c.id); a[i] = a[i] ? 0 : 1; commitSteps(pat, c.id, a, `${a[i] ? "set" : "cleared"} step ${i + 1} of ${c.id}`); } }}
        data-hint=${`${c.name ?? c.id} · step ${i + 1}${starts.has(i) ? " · a piano-roll note starts here" : ""}. Left-click or drag to set steps, right-click to clear (key 60).`}>${v && recentHit(v) ? html`<i class="hit" data-t=${v.startAt}></i>` : null}</button>`;
    });
    return html`<div class=${`ch-row${fl(`ch:${c.id}`)}${audible(c.id) ? "" : " quiet"}`} style=${`--c:${c.color ?? "#9aa5ae"}`}>
      ${Led(c, ci)}
      ${Knob(c, "pan")}${Knob(c, "gain")}
      <button class="name" aria-current=${c.id === sel} onClick=${() => { S.channel = c.id; paint(); }} onDblClick=${() => openChannel(c.id)}
        onContextMenu=${(e: MouseEvent) => menu(e, [
          { label: "Piano roll", act: () => { S.channel = c.id; toggleWin("piano", true); } }, { label: "Open channel window", act: () => openChannel(c.id) }, { label: "Rename…", act: () => renameChannel(c.id) }, { label: "Clone", act: () => cloneChannel(c.id) }, "-",
          { label: "Mute", on: !!c.mute, act: () => toggleFlag(ci, c, "mute") }, { label: "Solo", on: !!c.solo, hint: "Only soloed channels play", act: () => toggleFlag(ci, c, "solo", true) }, "-",
          { label: "Delete…", danger: true, act: () => deleteChannel(c.id) }])}
        data-hint=${`${c.name ?? c.id}: ${c.generator?.plugin ?? "instrument"} · context ${c.context ?? "fresh"} · listens to ${(c.inputs ?? []).map((i: any) => i.bus).join(", ") || "nothing"}. Click to select it, double-click for its channel window, right-click for the piano roll and more.`}>${c.name ?? c.id}</button>
      <div class="steps nocm">${groups(cells)}</div>
      <span class="target" tabindex="0" role="spinbutton" aria-label=${`${c.name ?? c.id} output bus`} aria-valuetext=${out}
        onWheel=${(e: WheelEvent) => { e.preventDefault(); const v = buses[clamp(bi + (e.deltaY < 0 ? -1 : 1), 0, buses.length - 1)]; target[c.id] = v; paint();
          later(`t:${c.id}`, () => { delete target[c.id]; if (v !== (c.output ?? "master")) patch([{ op: "add", path: `/channels/${ci}/output`, value: v }], `routed ${c.id} to ${v}`); }); }}
        data-hint=${`Output: mixer bus ${out}. Scroll to route it to another bus.`}>${out === "master" ? "M" : bi + 1}</span></div>`;
  });
  return html`<div class=${`rack${fl(`pat:${pat.id}`)}`} onDragOver=${dropOk("preset")} onDrop=${(e: DragEvent) => { const id = dragData(e, "preset"), pr = cat.presets.find((x: any) => x.id === id); if (pr) { e.preventDefault(); addPreset(pr); } }}>
    <div class="ch-row leds-row" aria-hidden="true"><span></span><span></span><span><span class="ph-tag"></span></span><span class="loop">${loopTxt(pat.loop)}</span><div class="steps leds">${groups(Array.from({ length: n }, () => html`<i></i>`))}</div><span></span></div>
    ${rows}
    <div class="rack-add"><button class="addch" onClick=${(e: MouseEvent) => openPicker("gen", e)} aria-label="Add a channel" data-hint="Add a channel: pick a generator (F8). Or drag an instrument here from the Browser (Alt+F8).">+</button>
      ${chs.length ? null : html`<span class="muted">Add a channel to start.</span>`}</div></div>`;
}

// ---- Piano Roll: instruction rows, notes with output previews; draw, move, resize, delete, box-select, properties ----
const UNPITCHED = ["drums", "brushes", "rock", "edm", "chipkit", "noise", "shout", "sample"]; // the same as src/project.ts
const PR = { row: 34, label: 118 }, VH = 64; // VH: the effort (velocity) lane
let pr: any = null, selNotes = new Set<number>(), lastLen = 96, pop: any = null, vd: any = null;
/** the effort lane, FL's velocity lane: drag over the bars to set each note's vel (0..1); one patch per drag */
function velDown(ev: PointerEvent, pat: any, ch: any, notes: any[]) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  const rc = (ev.currentTarget as HTMLElement).getBoundingClientRect(), real = notes.filter((x) => x.j >= 0), base = notesPath(pat, ch.id);
  vd = { vals: new Map<number, number>() };
  const at = (e: PointerEvent) => {
    const x = e.clientX - rc.left, v = Math.round(clamp(1 - (e.clientY - rc.top) / rc.height, 0, 1) * 100) / 100;
    for (const n of real) if (x >= (n.s / STEP) * Z.pr - 3 && x < ((n.s + n.len) / STEP) * Z.pr) vd.vals.set(n.j, v);
    paint();
  };
  at(ev);
  on(at, () => {
    const d = vd; vd = null; paint();
    const ops = [...d.vals].filter(([j, v]) => v !== (pat.notes[ch.id][j].vel ?? 0.5)).map(([j, v]) => ({ op: "add", path: `${base}/${j}/vel`, value: v }));
    patch(ops, `effort of ${ops.length} note${ops.length > 1 ? "s" : ""} of ${ch.id}`);
  });
}
function pianoNotes(pat: any, ch: any) {
  if (!pat || !ch) return [];
  const len = patLen(pat);
  const ns = (pat.notes?.[ch.id] ?? []).map((n: any, j: number) => ({ n, j, s: pos(n.start) % len, len: n.len ?? STEP, key: n.key ?? 60 }));
  (pat.steps?.[ch.id] ?? []).forEach((v: number, i: number) => v && ns.push({ n: { key: 60 }, j: -1, step: i, s: i * STEP, len: STEP, key: 60 }));
  for (const n of followed(pat, ch.id)) ns.push({ n, j: -1, s: n.start, len: n.len, key: n.key });
  for (const c of S.harmony?.[pat.id]?.clashes ?? []) if (c.ch === ch.id && ns[c.j]) ns[c.j].clash = c;
  return ns.map((x: any) => ({ ...x, instr: ch.keymap?.length ? ch.keymap.find((k: any) => k.key === x.key) : { key: x.key, name: pitchName(x.key) } }));
}
/** The roll's rows, highest on top: the keymap, or for an instrument channel (no keymap) every key from 5 below its lowest note to 5 above its highest, two octaves at least (48-72 when empty) */
function pianoRows(ch: any, notes: any[]) {
  if (ch.keymap?.length) return [...ch.keymap].sort((a: any, b: any) => b.key - a.key);
  const ks = notes.map((x) => x.key).filter(Number.isInteger);
  let lo = ks.length ? Math.min(...ks) - 5 : 48, hi = ks.length ? Math.max(...ks) + 5 : 72;
  const extra = Math.max(0, 24 - (hi - lo));
  lo = Math.max(0, Math.min(103, lo - (extra >> 1))); hi = Math.min(127, Math.max(lo + 24, hi + extra - (extra >> 1))); // clamped to 0-127, still two octaves
  return Array.from({ length: hi - lo + 1 }, (_, i) => ({ key: hi - i, name: pitchName(hi - i) }));
}
const notesPath = (pat: any, ch: string) => `/patterns/${S.project.patterns.indexOf(pat)}/notes/${ptr(ch)}`;
function prDown(ev: PointerEvent, pat: any, ch: any, rows: any[], notes: any[]) {
  const grid = ev.currentTarget as HTMLElement, rc = grid.getBoundingClientRect(), x = ev.clientX - rc.left, y = ev.clientY - rc.top;
  const step = Math.floor(x / Z.pr), row = Math.floor(y / PR.row), el = (ev.target as HTMLElement).closest<HTMLElement>(".note"), n = pat.lengthSteps ?? 16;
  const note = el ? notes[+el.dataset.i!] : null, base = notesPath(pat, ch.id);
  pop = null;
  if (ev.button === 2) {
    if (!note) return;
    if (note.j < 0 && note.step == null) return; // a followed note: the chord bar's menu changes it
    if (note.j < 0) { const a = stepsOf(pat, ch.id); a[note.step] = 0; return commitSteps(pat, ch.id, a, `cleared step ${note.step + 1} of ${ch.id}`); }
    selNotes.delete(note.j);
    return patch([{ op: "remove", path: `${base}/${note.j}` }], `deleted ${note.instr?.name ?? "note"} at ${posStr(note.s)} of ${ch.id}`);
  }
  if (ev.button !== 0) return;
  ev.preventDefault();
  if (ev.shiftKey || (!note && ev.altKey)) { // box select
    pr = { mode: "box", x0: x, y0: y, x1: x, y1: y };
    return on((e) => { pr.x1 = e.clientX - rc.left; pr.y1 = e.clientY - rc.top; paint(); }, () => {
      const [l, r, t, b] = [Math.min(pr.x0, pr.x1), Math.max(pr.x0, pr.x1), Math.min(pr.y0, pr.y1), Math.max(pr.y0, pr.y1)];
      selNotes = new Set(notes.filter((nt) => nt.j >= 0 && nt.s / STEP * Z.pr < r && (nt.s + nt.len) / STEP * Z.pr > l && rows.findIndex((k) => k.key === nt.key) * PR.row < b && (rows.findIndex((k) => k.key === nt.key) + 1) * PR.row > t).map((nt) => nt.j));
      pr = null; paint();
    });
  }
  if (!note) {
    if (!rows[row] || step >= n) return;
    selNotes.clear();
    const nn = { start: posStr(step * STEP), len: Math.min(lastLen, (n - step) * STEP), key: rows[row].key };
    return patch(!pat.notes ? [{ op: "add", path: `/patterns/${S.project.patterns.indexOf(pat)}/notes`, value: { [ch.id]: [nn] } }] : !pat.notes[ch.id] ? [{ op: "add", path: base, value: [nn] }] : [{ op: "add", path: `${base}/-`, value: nn }],
      `drew ${rows[row].name ?? "note"} at ${nn.start} of ${ch.id}`);
  }
  if (note.j < 0) return; // a step note: edit it in the rack
  if (!selNotes.has(note.j)) selNotes = new Set([note.j]);
  const edge = ev.clientX > el!.getBoundingClientRect().right - 7;
  pr = { mode: edge ? "size" : "move", x0: ev.clientX, y0: ev.clientY, ds: 0, dr: 0 };
  paint();
  on((e) => { pr.ds = Math.round((e.clientX - pr.x0) / Z.pr); pr.dr = edge ? 0 : Math.round((e.clientY - pr.y0) / PR.row); paint(); }, () => {
    const d = pr; pr = null; paint();
    if (!d.ds && !d.dr) return;
    const ops: any[] = [], len = patLen(pat);
    for (const nt of notes) {
      if (nt.j < 0 || !selNotes.has(nt.j)) continue;
      if (d.mode === "size") { const l = Math.max(STEP, nt.len + d.ds * STEP); ops.push({ op: "add", path: `${base}/${nt.j}/len`, value: l }); lastLen = l; continue; }
      const s = clamp(nt.s + d.ds * STEP, 0, len - STEP), r = clamp(rows.findIndex((k) => k.key === nt.key) + d.dr, 0, rows.length - 1);
      ops.push({ op: "add", path: `${base}/${nt.j}/start`, value: posStr(s) });
      if (rows[r].key !== nt.key) ops.push({ op: "add", path: `${base}/${nt.j}/key`, value: rows[r].key });
    }
    patch(ops, `${d.mode === "size" ? "resized" : "moved"} ${selNotes.size} note${selNotes.size > 1 ? "s" : ""} of ${ch.id}`);
  });
}
function savePop(pat: any, ch: any, form: HTMLFormElement) {
  const nt = pat.notes?.[ch.id]?.[pop.j], base = `${notesPath(pat, ch.id)}/${pop.j}`, f = new FormData(form), ops: any[] = [];
  for (const k of ["text", "when", "pass"]) {
    const v = String(f.get(k) ?? "").trim();
    if (v && v !== nt[k]) ops.push({ op: "add", path: `${base}/${k}`, value: v });
    else if (!v && nt[k] != null) ops.push({ op: "remove", path: `${base}/${k}` });
  }
  if (!!f.get("slide") !== !!nt.slide) ops.push({ op: "add", path: `${base}/slide`, value: !!f.get("slide") });
  pop = null; paint();
  patch(ops, `edited note ${posStr(pos(nt.start))} of ${ch.id}`);
}
document.addEventListener("keydown", (ev) => {
  if ((ev.key !== "Delete" && ev.key !== "Backspace") || !selNotes.size || (ev.target as HTMLElement).closest("input, textarea, select")) return;
  const pat = curPattern(), ch = selChannel(), base = notesPath(pat, ch);
  patch([...selNotes].sort((a, b) => b - a).map((j) => ({ op: "remove", path: `${base}/${j}` })), `deleted ${selNotes.size} notes of ${ch}`);
  selNotes.clear();
});
export function Piano() {
  const pat = curPattern(), ch = (S.project.channels ?? []).find((c: any) => c.id === selChannel());
  if (!pat || !ch) return html`<p class="empty-note">Pick a channel in the rack.</p>`;
  const n = pat.lengthSteps ?? 16, notes = pianoNotes(pat, ch), rows = pianoRows(ch, notes), color = ch.color ?? "#9aa5ae";
  const voices = liveVoices(pat.id).filter((v) => v.channel === ch.id), W = n * Z.pr;
  const pn = pop && pat.notes?.[ch.id]?.[pop.j], pitched = !ch.keymap?.length && !UNPITCHED.includes(ch.sound), spans: any[] = S.harmony?.[pat.id]?.spans ?? [], top = spans.length ? 38 : 18;
  // the rows of a chord's tones, lit: an instrument channel's rows go down one semitone at a time, so 12 stripes repeat
  const lit = (c: any) => `repeating-linear-gradient(${Array.from({ length: 12 }, (_, i) => `${c.pcs.includes((rows[0].key - i + 120) % 12) ? "#4fd1c12e" : "transparent"} ${i * PR.row}px ${(i + 1) * PR.row}px`)})`;
  return html`<div class=${`pr${fl(`ch:${ch.id}`)}`} style=${`--c:${color};--col:${Z.pr}px;--row:${PR.row}px;--top:${top}px`}>
    ${ChordBar(pat, ch, pitched)}
    <div class="pr-scroll" onWheel=${zoom("pr", 12, 96)} ref=${(el: HTMLElement | null) => { // open a channel's roll centred on its notes, once per channel and pattern
      const at = `${pat.id}|${ch.id}`, ks = notes.map((x: any) => x.key);
      if (!el || el.dataset.at === at) return;
      el.dataset.at = at;
      const mid = ks.length ? (Math.min(...ks) + Math.max(...ks)) / 2 : 60, i = Math.max(0, rows.findIndex((r: any) => r.key <= mid));
      el.scrollTop = Math.max(0, top + i * PR.row - el.clientHeight / 2);
    }}>
      <div class="pr-keys">${rows.map((k: any) => html`<div class=${ch.keymap?.length ? "pkey" : `pkey ${[1, 3, 6, 8, 10].includes(k.key % 12) ? "blk" : "wht"}`} data-hint=${ch.keymap?.length ? `Instruction ${k.name}: ${k.template ?? "{{note.text}}"}` : `Key ${k.key}`}><b>${k.name ?? `key ${k.key}`}</b><small>${k.key}</small></div>`)}
        <div class="vlabel" style=${`height:${VH}px`} data-hint="Effort lane: each bar is a note's velocity, its effort from 0 to 1">Effort</div></div>
      <div class="pr-main" style=${`width:${W}px`}>
        <div class="ruler" style=${`--bw:${Z.pr * 4}px`}>${Array.from({ length: Math.ceil(n / 4) }, (_, i) => html`<span>${posStr(i * 4 * STEP)}</span>`)}</div>
        ${spans.length ? html`<div class="pr-chords">${spans.map((c) => html`<span style=${`left:${c.s / STEP * Z.pr}px;width:${c.len / STEP * Z.pr}px`}>${c.name}</span>`)}</div>` : null}
        <div class="pr-grid nocm" style=${`height:${rows.length * PR.row}px;--prppt:${Z.pr / STEP}`} onPointerDown=${(e: PointerEvent) => prDown(e, pat, ch, rows, notes)}
          onDblClick=${(e: MouseEvent) => { const el = (e.target as HTMLElement).closest<HTMLElement>(".note"), nt = el && notes[+el.dataset.i!]; if (nt && nt.j >= 0) { pop = { j: nt.j, x: nt.s / STEP * Z.pr, y: (rows.findIndex((k: any) => k.key === nt.key) + 1) * PR.row }; paint(); } }}
          data-hint="Click to draw a note, drag a note to move it, its right edge to resize. Right-click deletes, Shift+drag selects, double-click edits the note. Ctrl+scroll zooms.">
          ${pitched ? spans.map((c) => html`<i class="tones" aria-hidden="true" style=${`left:${c.s / STEP * Z.pr}px;width:${c.len / STEP * Z.pr}px;background:${lit(c)}`}></i>`) : null}
          ${notes.map((x: any, i: number) => {
            const r = rows.findIndex((k: any) => k.key === x.key);
            if (r < 0) return null;
            const d = pr && x.j >= 0 && selNotes.has(x.j) ? pr : null, ds = d?.mode === "move" ? d.ds : 0, dr = d?.mode === "move" ? d.dr : 0, dl = d?.mode === "size" ? d.ds : 0;
            const vs = voices.filter((v) => v.key === x.key && v.rel === x.s), lv = vs.at(-1), live = S.run.running && vs.some((v) => v.status === "running" || v.status === "waiting");
            const wt = S.run.running && vs.some((v) => v.status === "waiting"), failed = lv?.status === "failed", out = preview(pat.id, ch.id, x.key, x.s);
            const badges = [x.clash && `clashes with ${x.clash.chord}`, wt && "⏳ harness", x.n.when && `if ${x.n.when}`, x.n.pass && `pass ${x.n.pass}`, x.n.slide && "slide ↝", x.j < 0 && (x.step == null ? "chord" : "step")].filter(Boolean);
            return html`<div class=${`note${x.j < 0 ? " stepnote" : ""}${live ? " lit" : ""}${failed ? " failed" : ""}${x.clash ? " clash" : ""}${x.j >= 0 && selNotes.has(x.j) ? " sel" : ""}`} data-i=${i}
                style=${`left:${(x.s / STEP + ds) * Z.pr + 1}px;top:${clamp(r + dr, 0, rows.length - 1) * PR.row + 2}px;width:${Math.max(8, (x.len / STEP + dl) * Z.pr - 2)}px`}
                data-hint=${`${x.instr?.name ?? `key ${x.key}`} at ${posStr(x.s)}, ${x.len / STEP} steps${x.n.when ? ` · when ${x.n.when}` : ""}${x.n.pass ? ` · pass ${x.n.pass}` : ""}${x.n.slide ? " · slide: continues the previous voice's conversation" : ""}${out ? ` · last output: ${String(out).slice(0, 120)}` : ""}${x.clash ? ` · a semitone above the ${pitchName(x.clash.tone)} in ${x.clash.chord}` : ""}${x.j < 0 ? (x.step == null ? " · follows the chords" : " · a step from the rack") : ". Drag to move, right edge to resize, double-click to edit, right-click to delete."}`}>
              <span class="l1"><b>${x.instr?.name ?? `key ${x.key}`}</b>${badges.map((b) => html`<span class="badge">${b}</span>`)}</span>
              <span class="out">${failed ? lv.error ?? "failed" : out ?? ""}</span><span class="tag">⏳ ${ch.name ?? ch.id}…</span>
              ${lv && recentHit(lv) ? html`<i class="hit" data-t=${lv.startAt}></i>` : null}</div>`;
          })}
          ${pr?.mode === "box" ? html`<div class="box" style=${`left:${Math.min(pr.x0, pr.x1)}px;top:${Math.min(pr.y0, pr.y1)}px;width:${Math.abs(pr.x1 - pr.x0)}px;height:${Math.abs(pr.y1 - pr.y0)}px`}></div>` : null}
          <div class="ph pat" aria-hidden="true"><span class="ph-tag"></span></div>
        </div>
        <div class="vel nocm" style=${`height:${VH}px`} onPointerDown=${(e: PointerEvent) => velDown(e, pat, ch, notes)} data-hint="Effort lane: drag up or down across the bars to set each note's velocity (its effort, 0 to 1)">
          ${notes.filter((x: any) => x.j >= 0).map((x: any) => { const v = vd?.vals.get(x.j) ?? x.n.vel ?? 0.5;
            return html`<i style=${`left:${(x.s / STEP) * Z.pr + 2}px;height:${v * 100}%`} data-hint=${`${x.instr?.name ?? "note"} at ${posStr(x.s)}: effort ${v}`}></i>`; })}</div>
      </div>
    </div>
    ${pn ? html`<form class="pop" style=${`left:${PR.label + pop.x}px;top:${pop.y + top + 40}px`} onSubmit=${(e: Event) => { e.preventDefault(); savePop(pat, ch, e.target as HTMLFormElement); }}
        onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Escape") { pop = null; paint(); } }}>
      <label>Text<input name="text" value=${pn.text ?? ""} placeholder="note.text in the template" autofocus/></label>
      <label>When<input name="when" value=${pn.when ?? ""} placeholder="CEL, e.g. loop.index > 0"/></label>
      <label>Pass<input name="pass" value=${pn.pass ?? ""} placeholder="N:M, e.g. 1:2"/></label>
      <label class="chk"><input type="checkbox" name="slide" checked=${!!pn.slide}/>Slide: continue the previous voice's conversation</label>
      <footer><button type="button" onClick=${() => { pop = null; paint(); }}>Cancel</button><button type="submit" class="primary">Save note</button></footer></form>` : null}
    <ul class="sr">${notes.filter((x: any) => x.j >= 0).map((x: any) => html`<li><button onClick=${() => patch([{ op: "remove", path: `${notesPath(pat, ch.id)}/${x.j}` }], `deleted note ${x.j} of ${ch.id}`)}>Delete ${x.instr?.name} note at ${posStr(x.s)}</button></li>`)}</ul>
  </div>`;
}

// ---- Mixer: strips (Master last), decaying meters, slots, FL-style routing: select a strip, then ▲ on another sends to it ----
const busName = (id: string) => (id === "master" ? "Master" : busOf(id)?.name ?? id);
const MODE: Record<string, string> = { final: "F", all: "A", sidechain: "SC" };
function slotDrop(e: DragEvent, bus: string, j: number) {
  const proc = dragData(e, "proc"), sl = dragData(e, "slot");
  if (proc) { e.preventDefault(); insertProc(bus, j, proc); }
  else if (sl && sl.bus === bus && sl.j !== j) { e.preventDefault(); moveSlot(bus, sl.j, j); }
}
const slotOver = (e: DragEvent) => { dropOk("proc")(e); dropOk("slot")(e); };
const MASTERS = ["limiter", "compressor", "none"];
const Strip = (c: any, ci: number, sel: string) => html`<div class=${`strip ch${c.mute || (S.project.channels.some((o: any) => o.solo) && !c.solo) ? " quiet" : ""}${fl(`ch:${c.id}`)}`} style=${`--c:${c.color ?? "#9aa5ae"}`} role="group" aria-label=${`Channel ${c.name ?? c.id}`}>
  <h3><button class="name" aria-current=${c.id === sel} onClick=${() => { S.channel = c.id; toggleWin("piano", true); }} data-hint=${`${c.name ?? c.id}: click to open it in the piano roll`}>${c.name ?? c.id}</button></h3>
  ${Fader(c)}<div class="val">${dial(c, "gain").txt}</div>
  ${["pan", "reverb", "delay"].map((k) => html`<div class="mk"><span>${FIELD[k].name}</span>${Knob(c, k)}<span class="val">${dial(c, k).txt}</span></div>`)}
  <div class="ms"><button class=${c.mute ? "on" : ""} aria-pressed=${!!c.mute} onClick=${() => toggleFlag(ci, c, "mute")} data-hint=${`${c.mute ? "Muted" : "On"}. Click to ${c.mute ? "unmute" : "mute"}.`}>Mute</button>
    <button class=${c.solo ? "on solo" : "solo"} aria-pressed=${!!c.solo} onClick=${() => toggleFlag(ci, c, "solo", true)} data-hint=${`${c.solo ? "Solo" : "Not solo"}. Only soloed channels play.`}>Solo</button></div></div>`;
/** the Channels tab: what you hear, a strip per channel, then the song's master stage */
function Channels() {
  const chs: any[] = S.project.channels ?? [], sel = selChannel(), master = S.project.mix?.master ?? "limiter";
  return html`<div class="strips">${chs.map((c, ci) => Strip(c, ci, sel))}
    <div class="strip master ch" role="group" aria-label="Master stage"><h3><i>M</i><span class="bn">Master</span></h3>
      <label class="mk"><span>Stage</span><select value=${master} aria-label="Master stage" data-hint="Master stage: limiter catches peaks, compressor evens out sections, none leaves the mix as it is"
        onChange=${(e: any) => patch(S.project.mix ? [{ op: "add", path: "/mix/master", value: e.target.value }] : [{ op: "add", path: "/mix", value: { master: e.target.value } }], `master stage ${e.target.value}`)}>
        ${MASTERS.map((x) => html`<option value=${x}>${x}</option>`)}</select></label></div></div>`;
}
export function Mixer() {
  const tab = S.mixTab, set = (t: string) => { S.mixTab = t; paint(); };
  return html`<div class="mx">
    <div class="mon-bar" role="tablist">
      <button role="tab" aria-selected=${tab === "channels"} onClick=${() => set("channels")} data-hint="Channels: each channel's volume, pan, reverb, delay, mute and solo, and the master stage">Channels</button>
      <button role="tab" aria-selected=${tab === "buses"} onClick=${() => set("buses")} data-hint="Agent buses: where the agents' frames flow, with their processors and sends">Agent buses</button></div>
    ${tab === "buses" ? Buses() : Channels()}</div>`;
}
function Buses() {
  const buses = [...(S.project.mixer?.buses ?? []), { id: "master", name: "Master", ...(S.project.mixer?.master ?? {}) }];
  const m = S.run.buses, selId = S.monitorBus, selB = buses.find((b: any) => b.id === selId), routing = selB && selB.id !== "master";
  const selSends: any[] = routing ? selB.sends ?? [{ to: "master", mode: "all" }] : [];
  return html`<div class="mx-bar">
      <button onClick=${addBus} data-hint="Add a mixer bus. Right-click its name to rename it.">+ Bus</button>
      <span class="lbl">send mode</span><button class="mode" onClick=${() => { S.sendMode = SEND_MODES[(SEND_MODES.indexOf(S.sendMode) + 1) % SEND_MODES.length]; paint(); }}
        data-hint="The mode of new sends: final (only voices' answers), all (every frame), sidechain (control only: a gate there reads it as side.last). Click to cycle.">${S.sendMode}</button>
      <span class="muted">${routing ? `Routing ${busName(selId)}: click ▲ under a strip to send to it (${S.sendMode}), again to remove` : "Select a strip to route it"}</span></div>
    <div class="strips">${buses.map((b: any, i: number) => {
    const mt = m[b.id] ?? { frames: 0, cost: 0, errors: 0 }, sends = b.id === "master" ? [] : b.sends ?? [{ to: "master", mode: "all" }];
    const n = Math.min(10, Math.max(4, (b.slots?.length ?? 0) + 1)), slots = Array.from({ length: n }, (_, j) => b.slots?.[j] ?? null);
    const isSel = selId === b.id, inc = selSends.find((s) => s.to === b.id), select = () => { S.monitorBus = b.id; S.monTab = b.id === "master" ? "master" : "bus"; toggleWin("monitor", true); };
    return html`<div class=${`strip${b.id === "master" ? " master" : ""}${isSel ? " monitored" : ""}${inc ? " recv" : ""}${fl(`bus:${b.id}`)}`} role="group" tabindex="0" aria-label=${`Bus ${busName(b.id)}`} data-bus=${b.id}
        onClick=${select} onKeyDown=${(e: KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) select(); }}
        data-hint=${`Bus ${b.name ?? b.id}${b.join ? ` · join ${b.join}` : ""}. Click to select and monitor it (then route it with ▲ on other strips). Right-click the name to rename, delete or set the join.`}>
      <h3 onContextMenu=${(e: MouseEvent) => busMenu(e, b)}><i>${b.id === "master" ? "M" : i + 1}</i><span class="bn">${b.name ?? b.id}</span>${inc ? html`<span class="rx" data-hint=${`Receives a ${inc.mode} send from ${busName(selId)}`}>◀ ${MODE[inc.mode] ?? inc.mode}</span>` : null}</h3>
      <div class="meter" data-bus=${b.id} role="meter" aria-label=${`${b.id} level`} aria-valuenow=${mt.frames} aria-valuemin="0">
        <i></i><i></i><b class="pkl"></b>${mt.at ? html`<b class="hit pk" data-t=${mt.at}></b>` : null}</div>
      <div class="stat"><span>${mt.frames} fr</span>${showUsd(mt.cost) && html`<span>$${mt.cost.toFixed(3)}</span>`}<span class=${mt.errors ? "err" : ""}>⚠${mt.errors}</span></div>
      ${slots.map((s: any, j: number) => s
        ? html`<div class="slot" draggable="true" onDragStart=${(e: DragEvent) => { e.dataTransfer!.setData("application/x-alp-slot", JSON.stringify({ bus: b.id, j })); e.dataTransfer!.effectAllowed = "move"; }}
            onDragOver=${slotOver} onDrop=${(e: DragEvent) => slotDrop(e, b.id, j)} onClick=${(e: Event) => e.stopPropagation()}
            onDblClick=${(e: MouseEvent) => { e.stopPropagation(); S.slotEd = { bus: b.id, j, x: e.clientX - 30, y: e.clientY + 14 }; paint(); }}
            onContextMenu=${(e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); removeSlot(b.id, j); }}
            data-hint=${`Slot ${j + 1}: ${s.plugin} ${JSON.stringify(s.params ?? {}).slice(0, 120)}. Double-click to edit, drag to reorder, right-click to remove.`}>${j + 1} ${s.plugin.replace("fx.", "")}${s.plugin === "fx.gate" && s.params?.condition?.startsWith("side") ? " ◀SC" : ""}</div>`
        : html`<div class="slot empty" role="button" tabindex="0" onClick=${(e: MouseEvent) => { e.stopPropagation(); openPicker("proc", e, { bus: b.id, slot: j }); }} onDragOver=${slotOver} onDrop=${(e: DragEvent) => slotDrop(e, b.id, j)}
            data-hint="Empty slot: click to insert a processor, or drop one from the Browser">${j + 1} —</div>`)}
      <div class="sends">${sends.map((s: any) => html`<div class=${`send${isSel ? " hot" : ""}`} data-hint=${`Send to ${busName(s.to)}, mode ${s.mode}`}>→ ${busName(s.to)} ${MODE[s.mode] ?? s.mode}</div>`)}
        ${b.id !== "master" && !sends.length ? html`<div class="send muted">no sends</div>` : null}
        ${b.id === "master" ? (b.targets ?? []).map((t: any) => html`<div class="send muted">⇥ ${t.type}</div>`) : null}</div>
      ${routing && !isSel ? html`<button class=${`sendtog${inc ? " on" : ""}`} aria-pressed=${!!inc} onClick=${(e: Event) => { e.stopPropagation(); toggleSend(selId, b.id); }}
          data-hint=${inc ? `${busName(selId)} sends ${inc.mode} here. Click to remove the send.` : `Send ${busName(selId)} to ${busName(b.id)} (${S.sendMode})`}>${inc ? `▲ ${MODE[inc.mode] ?? inc.mode}` : "▲"}</button>` : html`<span class="sendtog none"></span>`}</div>`;
  })}</div>`;
}

// ---- Tracer: voice Gantt by wall time + frame list ----
export function Tracer() {
  const tk = S.latest, wt = waiting();
  const bar = wt.length ? html`<div class="waitbar" role="status">${waitFor(wt[0])}: ${wt.map((v: any) => html`<b>${chName(v.channel)}</b> <span class="muted">(pass ${v.pass + 1}, voice ${v.voice})</span> `)}</div>` : null;
  if (!tk) return html`${bar}<p class="empty-note">No takes yet. Press Space to play, or let your harness call run_start.</p>`;
  const vs: any[] = tk.voices.filter((v: any) => v.startMs != null), end = Math.max(1, ...vs.map((v) => v.endMs ?? v.startMs));
  const frames = (tk.frames ?? []).filter((f: any) => S.voice == null || f.voice === S.voice), r = tk.run;
  return html`${bar}<div class="tr-head muted">take ${r.id} · ${r.status}${r.stopped ? `: ${r.stopped}` : ""} · ${r.passes} passes · ${vs.length} voices${showUsd(r.costUsd) ? ` · $${r.costUsd.toFixed(4)}` : ""} · ${end} ms</div>
    <div class="tr"><div class="gantt">${vs.map((v) => html`<button class=${`vrow${fl(`voice:${v.voice}`)}`} data-k=${`v:${v.voice}`} aria-pressed=${S.voice === v.voice} onClick=${() => { S.voice = S.voice === v.voice ? null : v.voice; paint(); }}
        data-hint=${`${chName(v.channel)} · pass ${v.pass + 1} · ${v.status} · ${(v.endMs ?? v.startMs) - v.startMs} ms${showUsd(v.costUsd) ? ` · $${v.costUsd.toFixed(4)}` : ""}${v.cached ? " · cached" : ""}. Click to filter frames.`}>
      <span>${chName(v.channel)} · pass ${v.pass + 1}${v.cached ? " ⧉" : ""}</span><span class="vtrack"><i class=${v.status} style=${`background:${chColor(v.channel)};left:${(v.startMs / end) * 100}%;width:${(((v.endMs ?? v.startMs) - v.startMs) / end) * 100}%`}></i></span></button>`)}</div>
    <div class="frames">${S.voice != null ? html`<p class="muted">Frames of one voice. Click it again to show all.</p>` : null}${frames.map((f: any) => html`<div class="frame"><header><span class=${`k ${f.kind}`}>${f.kind}</span><span class=${`trust ${f.trust}`}>${f.trust ?? "trusted"}</span><span>${chName(f.channel)} → ${f.bus} · pass ${f.pass + 1}${f.final ? " · final" : ""}</span></header>
      <p>${f.text ?? ""}${f.json !== undefined ? html`<span class="muted">${f.text ? "\n" : ""}${JSON.stringify(f.json)}</span>` : null}</p></div>`)}</div></div>`;
}

// ---- Monitor: the speaker. "Now playing" on Master (with what changed), every bus live for this pass, or one bus ----
let dismissed = (() => { try { return localStorage.getItem("agentloops.monitor.hint") === "0"; } catch { return false; } })();
let stick = true;
const fText = (f: any) => {
  const j = f.json !== undefined && f.json !== null ? JSON.stringify(f.json, null, 2) : null;
  return f.text && !(j && f.text === JSON.stringify(f.json)) ? f.text + (j ? `\n${j}` : "") : j ?? f.text ?? "";
};
/** finished runs grouped into distinct Master outputs: consecutive repeats with the same output are one version */
function versions() {
  const gs: any[] = [];
  for (const r of S.runs) {
    if (!r.ended || !r.master.length) continue;
    const text = r.master.map(fText).join("\n\n"), last = gs.at(-1);
    if (last?.text === text) last.runs.push(r); else gs.push({ text, runs: [r], ch: r.master.at(-1).channel });
  }
  return gs;
}
const span = (rs: any[]) => { const a = rs[0].repeat, b = rs.at(-1).repeat; return !a ? (rs.length > 1 ? `${rs.length} plays` : "song play") : a === b ? `repeat ${a}` : `repeats ${a}–${b}`; };
const Frame = (f: any, bus = false) => html`<article class=${`mf${f.kind === "error" ? " err" : ""}`} style=${`--c:${chColor(f.channel)}`}>
  <header><b>${chName(f.channel)}</b>${bus ? html`<span class="bus">→ ${f.bus}</span>` : null}<span>pass ${f.pass + 1}</span>${f.repeat ? html`<span>repeat ${f.repeat}</span>` : null}${f.kind !== "message" ? html`<span class="k">${f.kind}</span>` : null}${f.final ? null : html`<span class="k">partial</span>`}</header>
  ${fText(f) ? html`<p class=${f.json != null && !f.text ? "json" : ""}>${fText(f)}</p>` : null}</article>`;
function MasterView() {
  const gs = versions(), cur = S.runs.at(-1), arriving = cur && !cur.ended && cur.master.length ? cur : null, latest = gs.at(-1), prev = gs.at(-2);
  if (!latest && !arriving) return dismissed ? html`<p class="empty-note">${playing() ? "Playing. Nothing has reached Master yet." : "Nothing has reached Master yet."}</p>`
    : html`<div class="explain"><p>Press Space to play. Agents run when the playhead reaches their notes; what reaches Master appears here.</p>
      <button onClick=${() => { dismissed = true; try { localStorage.setItem("agentloops.monitor.hint", "0"); } catch {} paint(); }} aria-label="Dismiss">Got it</button></div>`;
  const dupes = latest ? latest.runs.slice(1) : [], cached = dupes.length && dupes.every((r: any) => r.cached); // the first run of a version made it; the rest replayed it
  return html`
    ${arriving ? html`<section class="np arriving" style=${`--c:${chColor(arriving.master.at(-1).channel)}`}><header><b>Arriving</b><span>${span([arriving])}, still playing</span></header>
      <p>${arriving.master.map(fText).join("\n\n")}</p></section>` : null}
    ${latest ? html`<section class="np" style=${`--c:${chColor(latest.ch)}`} data-hint=${prev ? "Master output of the latest repeat. Green words are new since the previous version, struck-through words were removed." : "Master output of the latest repeat"}>
      <header><b>Now playing</b><span>${span(latest.runs.slice(-1))}</span>${prev ? html`<span class="muted">changes since ${span(prev.runs.slice(-1))}</span>` : null}</header>
      <p>${prev ? wdiff(prev.text, latest.text).map((d) => d.op === "+" ? html`<ins>${d.t}</ins>` : d.op === "-" ? html`<del>${d.t}</del>` : d.t) : latest.text}</p>
      ${dupes.length ? html`<div class="same" data-hint="Later repeats produced exactly the same Master output (text and json)">♻ unchanged ×${latest.runs.length} <small>${span(latest.runs)}</small>${cached ? html`<span class="k">cached</span>` : null}</div>` : null}</section>` : null}
    ${gs.length > 1 ? html`<details class="hist"><summary data-hint="Earlier distinct Master outputs, newest first">History · ${gs.length} versions</summary>
      ${[...gs].reverse().map((g, i) => html`<details><summary>${i === 0 ? "now" : span(g.runs)} <span class="muted">${g.text.split("\n").find((l: string) => l.trim()) ?? ""}</span></summary><p>${g.text}</p></details>`)}</details>` : null}`;
}
function LiveView() {
  const r = S.run, fs = S.monitor.filter((f: any) => f.runId === r.id && f.pass === r.pass), latest = versions().at(-1);
  return html`${latest ? html`<div class="pin" style=${`--c:${chColor(latest.ch)}`} data-hint="The latest Master output, pinned"><b>Master</b> ${latest.text}</div>` : null}
    ${r.id ? html`<div class="divider">pass ${r.pass + 1}${r.repeat ? ` · repeat ${r.repeat}` : ""}${r.running ? "" : " · ended"}</div>` : null}
    ${fs.length ? fs.map((f: any) => Frame(f, true)) : html`<p class="empty-note">${r.running ? "Waiting for the first frame of this pass." : "Play to see every bus's frames as they arrive."}</p>`}`;
}
export function Monitor() {
  const tab = S.monTab, bus = S.monitorBus, set = (t: string) => { S.monTab = t; paint(); };
  return html`<div class="mon">
    <div class="mon-bar" role="tablist">
      <button role="tab" aria-selected=${tab === "master"} onClick=${() => set("master")} data-hint="Master: what the song outputs now, what changed, and earlier versions">Master</button>
      <button role="tab" aria-selected=${tab === "live"} onClick=${() => set("live")} data-hint="Live: every bus's frames for the current pass, as they arrive">Live</button>
      ${bus !== "master" ? html`<button role="tab" aria-selected=${tab === "bus"} onClick=${() => set("bus")} data-hint=${`Bus ${bus}: what it emits (click a mixer strip to switch)`}>bus ${bus}</button>` : null}
      <span class="sp"></span></div>
    <div class="mon-feed" ref=${(el: HTMLElement | null) => { if (el && stick && tab !== "master") el.scrollTop = el.scrollHeight; }} onScroll=${(e: Event) => { const el = e.target as HTMLElement; stick = el.scrollHeight - el.scrollTop - el.clientHeight < 30; }}
      aria-live="polite">
      ${tab === "live" ? LiveView() : tab === "bus" ? (S.monitor.some((f: any) => f.bus === bus) ? S.monitor.filter((f: any) => f.bus === bus).slice(-60).map((f: any) => Frame(f)) : html`<p class="empty-note">Nothing has reached ${bus} yet.</p>`) : MasterView()}
    </div></div>`;
}
