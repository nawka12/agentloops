// Chord charts: a pattern's `chords` ("Dm7 | Bbmaj7 | Gm7 | C7sus4 A7") and the notes of the channels that `follow` it. Pure; project.ts reads the song.
import { BAR, STEP } from "./project.ts";

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** chord qualities, in semitones from the root */
const QUALITY: Record<string, number[]> = {
  "": [0, 4, 7], m: [0, 3, 7], 5: [0, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7],
  6: [0, 4, 7, 9], m6: [0, 3, 7, 9], 69: [0, 4, 7, 9, 14], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14],
  7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], mMaj7: [0, 3, 7, 11], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], "7#5": [0, 4, 8, 10], "7b5": [0, 4, 6, 10], "7sus4": [0, 5, 7, 10],
  9: [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], "9sus4": [0, 5, 7, 10, 14], "7b9": [0, 4, 7, 10, 13], "7#9": [0, 4, 7, 10, 15],
  11: [0, 7, 10, 14, 17], m11: [0, 3, 7, 10, 14, 17], "maj7#11": [0, 4, 7, 11, 18], 13: [0, 4, 7, 10, 14, 21], m13: [0, 3, 7, 10, 14, 21], maj13: [0, 4, 7, 11, 14, 21],
};
const ALIAS: Record<string, string> = { M: "", maj: "", min: "m", "-": "m", M7: "maj7", "Δ": "maj7", "Δ7": "maj7", min7: "m7", "-7": "m7", M9: "maj9", min9: "m9", mM7: "mMaj7", "m(maj7)": "mMaj7", o: "dim", "°": "dim", o7: "dim7", "°7": "dim7", "ø": "m7b5", "ø7": "m7b5", "+": "aug", "+7": "7#5", aug7: "7#5", sus: "sus4", "7sus": "7sus4", "9sus": "9sus4", "6/9": "69" };

/** one chord of a chart: where it sounds (ticks from the pattern's start), its tones above the root, its bass note, and every pitch class in it. N.C. (no chord) has no tones. */
export type Span = { s: number; len: number; name: string; root: number; tones: number[]; bass: number; pcs: number[] };
function parse(name: string): Omit<Span, "s" | "len"> {
  if (/^n\.?c\.?$/i.test(name)) return { name: "N.C.", root: 0, tones: [], bass: 0, pcs: [] };
  const m = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(name), pc = (l: string, a: string) => (PC[l] + (a === "#" ? 1 : a === "b" ? 11 : 0)) % 12;
  const tones = m && QUALITY[ALIAS[m[3]] ?? m[3]];
  if (!tones) throw new Error(`unknown chord '${name}'`);
  const root = pc(m[1], m[2]), bass = m[4] ? pc(m[4], m[5]) : root;
  return { name, root, tones, bass, pcs: [...new Set([bass, ...tones.map((t) => (root + t) % 12)])] };
}
/** a chart as chords with positions, over a pattern `len` ticks long: `|` separates bars, the chords in a bar share it equally, and a chart shorter than the pattern repeats. Throws on a chart it can't read. */
export function chart(text: unknown, len: number): Span[] {
  if (typeof text !== "string" || !text.trim()) throw new Error("chords must be text");
  const bars = text.trim().replace(/^\||\|$/g, "").split("|").map((b) => b.trim().split(/\s+/).filter(Boolean)), n = Math.ceil(len / BAR);
  bars.forEach((b, i) => {
    if (!b.length) throw new Error(`bar ${i + 1} of the chords is empty`);
    if (BAR / STEP % b.length) throw new Error(`bar ${i + 1} has ${b.length} chords, which do not split it evenly`);
  });
  if (bars.length > n) throw new Error(`the chords have ${bars.length} bars but the pattern has ${n}`);
  const parsed = bars.map((b) => b.map(parse));
  return Array.from({ length: n }, (_, i) => { const b = parsed[i % bars.length], l = BAR / b.length; return b.map((c, j) => ({ ...c, s: i * BAR + j * l, len: l })); })
    .flat().filter((c) => c.s < len).map((c) => ({ ...c, len: Math.min(c.len, len - c.s) }));
}

/** how a channel follows the chart. `rhythm`: a character per 16th step, repeated: x plays, - holds, . rests (default: each chord held). `around`: the key it stays near. */
export type Follow = { part?: "chords" | "bass" | "arp"; rhythm?: string; around?: number };
export const PARTS = { chords: 55, bass: 36, arp: 72 }; // each part's default `around`: chords under a singer (keys 62-69), bass at C3, arp above
const near = (pc: number, k: number) => k - 6 + ((pc - k + 6) % 12 + 12) % 12; // the key of pitch class pc nearest to k
/** the chord's keys, low to high: the close voicing that moves least from `prev` and stays near `around`. Four notes at most (a channel's default polyphony): a bigger chord leaves its root to the bass, then its fifth. */
function voice(c: Span, around: number, prev: number[]): number[] {
  let t = c.tones;
  if (t.length > 4) t = t.filter((x) => x !== 0);
  if (t.length > 4) t = t.filter((x) => x !== 7);
  const pcs = [...new Set(t.map((x) => (c.root + x) % 12))].sort((a, b) => a - b);
  const all = pcs.flatMap((_, i) => [-12, 0, 12].map((o) => { let k = near(pcs[i], around) + o; return [k, ...[...pcs.slice(i + 1), ...pcs.slice(0, i)].map((pc) => (k += (pc - (k % 12) + 12) % 12))]; }));
  const cost = (ks: number[]) => Math.abs(ks.reduce((a, b) => a + b, 0) / ks.length - around) + 2 * ks.filter((k, i) => k - ks[i - 1] === 1).length // a semitone between neighbours sounds muddy
    + (prev.length ? ks.reduce((a, k) => a + Math.min(...prev.map((q) => Math.abs(q - k))), 0) : 0);
  return all.reduce((best, ks) => (cost(ks) < cost(best) ? ks : best), all[0] ?? []);
}
/** the notes a following channel plays. A chord that changes under a held note starts the new chord. */
export function followNotes(spans: Span[], f: Follow, len: number): { start: number; len: number; key: number }[] {
  const part = f?.part ?? "chords", around = f?.around ?? PARTS[part], r = String(f?.rhythm ?? "").replace(/[\s|]/g, ""), out: { start: number; len: number; key: number }[] = [];
  let keys: number[] = [], cur: typeof out = [], held = false, k = 0;
  for (let i = 0; i * STEP < len; i++) {
    const c = r ? r[i % r.length] : i ? "-" : "x", now = spans.find((x) => x.s === i * STEP);
    if (now) { keys = part === "bass" ? now.tones.length ? [near(now.bass, around)] : [] : voice(now, around, keys); if (part === "arp" && keys.length === 3) keys = [...keys, keys[0] + 12]; k = 0; }
    if (c !== "x" && !(c === "-" && held)) { held = false; continue; }
    held = true;
    if (c === "-" && !now) { for (const n of cur) n.len += STEP; continue; }
    cur = (part === "arp" ? keys.length ? [keys[k++ % keys.length]] : [] : keys).map((key) => ({ start: i * STEP, len: STEP, key }));
    out.push(...cur);
  }
  return out;
}

/** a note held a beat or longer over a chord, a semitone above one of its tones without being one itself: the wrong-note sound. Returns where, the chord and the tone's key. */
export function clash(spans: Span[], n: { start: number; len: number; key: number }) {
  const pc = n.key % 12, c = spans.find((x) => Math.min(x.s + x.len, n.start + n.len) - Math.max(x.s, n.start) >= 4 * STEP && !x.pcs.includes(pc) && x.pcs.includes((pc + 11) % 12));
  return c && { at: Math.max(n.start, c.s), chord: c.name, tone: n.key - 1 };
}
