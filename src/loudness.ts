// ITU-R BS.1770-4 / EBU R128 loudness of a 16-bit PCM WAV, whole and per span. The peak is a sample peak, not a true peak (no oversampling).

export type Span = [number, number]; // seconds

/** K-weighting (BS.1770 stage 1 high shelf, stage 2 high pass) as [b0, b1, b2, a1, a2] per stage, for any sample rate */
function kWeight(fs: number): number[][] {
  const K = Math.tan(Math.PI * 1681.974450955533 / fs), Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416, Q = 0.7071752369554196, a0 = 1 + K / Q + K * K;
  const K2 = Math.tan(Math.PI * 38.13547087602444 / fs), Q2 = 0.5003270373238773, d = 1 + K2 / Q2 + K2 * K2;
  return [
    [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0],
    [1, -2, 1, 2 * (K2 * K2 - 1) / d, (1 - K2 / Q2 + K2 * K2) / d],
  ];
}

/** Loudness and sample peak (dBFS) of a WAV's samples in [a, b) frames; lufs null under 400 ms or when every block is gated out */
function one(y: Float32Array[], pcm: (i: number, c: number) => number, fs: number, a: number, b: number) {
  const L = Math.round(0.4 * fs), H = Math.round(0.1 * fs), ch = y.length;
  let peak = 0;
  for (let i = a; i < b; i++) for (let c = 0; c < ch; c++) peak = Math.max(peak, Math.abs(pcm(i, c)));
  const z: number[] = []; // per block: sum over channels of the mean square
  if (b - a >= L) {
    const sum = new Float64Array(ch); // running sums of squares over the window [s, s + L)
    for (let i = a; i < a + L; i++) for (let c = 0; c < ch; c++) sum[c] += y[c][i] * y[c][i];
    for (let s = a; s + L <= b; s += H) {
      if (s > a) for (let i = s - H; i < s - H + H; i++) for (let c = 0; c < ch; c++) sum[c] += y[c][i + L] * y[c][i + L] - y[c][i] * y[c][i];
      z.push(sum.reduce((p, q) => p + q, 0) / L);
    }
  }
  const lk = (v: number) => -0.691 + 10 * Math.log10(v), mean = (xs: number[]) => xs.reduce((p, q) => p + q, 0) / xs.length;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const abs = z.filter((v) => lk(v) > -70); // absolute gate
  let lufs: number | null = null;
  if (abs.length) {
    const rel = lk(mean(abs)) - 10; // relative gate: 10 LU below the ungated mean
    const kept = abs.filter((v) => lk(v) > rel);
    lufs = r1(lk(mean(kept)));
  }
  return { lufs, peakDb: peak > 0 ? r1(20 * Math.log10(peak / 32768)) : null };
}

/** Measure a 16-bit PCM WAV: the whole file, and each [startSec, endSec] span. The filter runs once; blocks must lie fully inside a span. */
export function measure(wav: Buffer, spans: Span[]) {
  const ch = wav.readUInt16LE(22), fs = wav.readUInt32LE(24), frames = Math.floor((wav.length - 44) / (2 * ch));
  const pcm = (i: number, c: number) => wav.readInt16LE(44 + 2 * (i * ch + c));
  const [s1, s2] = kWeight(fs), y: Float32Array[] = [];
  for (let c = 0; c < ch; c++) {
    const x = new Float32Array(frames);
    for (let i = 0; i < frames; i++) x[i] = pcm(i, c) / 32768;
    for (const [b0, b1, b2, a1, a2] of [s1, s2]) { // direct form I
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < frames; i++) { const v = x[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; x[i] = o; }
    }
    y.push(x);
  }
  const at = (t: number) => Math.min(frames, Math.max(0, Math.round(t * fs)));
  return { ...one(y, pcm, fs, 0, frames), spans: spans.map(([s, e]) => one(y, pcm, fs, at(s), at(e))) };
}

export const BANDS = ["sub", "low", "mid", "high", "air"]; // < 60 Hz, 60-250, 250-2000, 2000-6000, >= 6000 (DC excluded)
const EDGES = [60, 250, 2000, 6000], FRAME = 4096, HOP = 2048;
const r1 = (v: number) => Math.round(v * 10) / 10, dbOf = (v: number) => v > 0 ? r1(10 * Math.log10(v)) : null;

/** Power per band (a record keyed by BANDS) in dB re full scale, 0.1 dB; null for no power */
export const bandDb = (p: number[]) => Object.fromEntries(BANDS.map((b, i) => [b, dbOf(p[i])]));

/** In-place iterative radix-2 FFT of re/im (length a power of two); `rev` is the bit-reversal table */
function fft(re: Float64Array, im: Float64Array, rev: Uint16Array, cos: Float64Array, sin: Float64Array) {
  const n = re.length;
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, step = n / len;
    for (let a = 0; a < n; a += len) for (let k = 0; k < h; k++) {
      const wr = cos[k * step], wi = -sin[k * step], i = a + k, j = i + h, tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr;
      re[j] = re[i] - tr; im[j] = im[i] - ti; re[i] += tr; im[i] += ti;
    }
  }
}

/** Mean power (mean square, full scale 1, averaged over channels) per BANDS band, for the whole file and each span. 4096-sample Hann frames, hop 2048; a frame counts for the spans containing its centre. A sine of amplitude A reads A²/2 in its band. With `keep`, `frames[j]` is also the band powers of each frame in span j, in time order (the same count for any file of one length). */
export function bandPower(wav: Buffer, spans: Span[], keep = false): { whole: number[]; spans: number[][]; frames: number[][][] } {
  const ch = wav.readUInt16LE(22), fs = wav.readUInt32LE(24), frames = Math.floor((wav.length - 44) / (2 * ch)), N = FRAME;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)), norm = 1 / (N * N * 0.375 * ch); // mean(Hann²) = 3/8
  const cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N)), sin = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin(2 * Math.PI * i / N));
  const rev = new Uint16Array(N); for (let i = 1; i < N; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? N >> 1 : 0);
  const band = Uint8Array.from({ length: N / 2 + 1 }, (_, k) => EDGES.filter((e) => k * fs / N >= e).length); // band of each bin
  const whole = new Array(BANDS.length).fill(0), per = spans.map(() => new Array(BANDS.length).fill(0)), nSpan = spans.map(() => 0), fr: number[][][] = spans.map(() => []), re = new Float64Array(N), im = new Float64Array(N);
  const pcm = new Int16Array(frames * ch); for (let i = 0; i < pcm.length; i++) pcm[i] = wav.readInt16LE(44 + 2 * i);
  let n = 0;
  for (let s = 0; s + N <= frames; s += HOP, n++) {
    const mid = (s + N / 2) / fs, p = new Array(BANDS.length).fill(0);
    for (let c = 0; c < ch; c += 2) { // two channels per FFT: L as real, R as imaginary, so |L|² + |R|² = (|Z[k]|² + |Z[N-k]|²) / 2
      const two = c + 1 < ch; let any = false;
      for (let i = 0; i < N; i++) {
        const l = pcm[(s + i) * ch + c], r = two ? pcm[(s + i) * ch + c + 1] : 0;
        if (l || r) any = true; re[i] = l / 32768 * win[i]; im[i] = r / 32768 * win[i];
      }
      if (!any) continue; // digital silence: nothing to add
      fft(re, im, rev, cos, sin);
      for (let k = 1; k <= N / 2; k++) p[band[k]] += (two ? (re[k] * re[k] + im[k] * im[k] + re[N - k] * re[N - k] + im[N - k] * im[N - k]) / 2 : re[k] * re[k] + im[k] * im[k]) * (k === N / 2 ? 1 : 2) * norm;
    }
    for (let b = 0; b < p.length; b++) whole[b] += p[b];
    spans.forEach(([a, e], j) => { if (mid >= a && mid < e) { nSpan[j]++; if (keep) fr[j].push(p); for (let b = 0; b < p.length; b++) per[j][b] += p[b]; } });
  }
  return { whole: whole.map((v) => n ? v / n : 0), spans: per.map((p, j) => p.map((v) => nSpan[j] ? v / nSpan[j] : 0)), frames: fr };
}

/** Which stem fills each band, per span. A part is `{id, spans, plays, frames}`: `spans[i]` its band powers averaged over span i (null where silent), `plays[i]` whether it has notes there, `lufs[i]` its loudness there (null: silent or under 400 ms), `frames[i]` its per-frame band powers there (bandPower's `frames`). Returns per span the summed power per band in dB with the stems holding a share (integer %, biggest first, averaged over the span, tails included), and `buried`: stems that play there and either hold a share of no band while active, or sit 30 dB or more under the section's loudness. */
export function balance(parts: { id: string; spans: (number[] | null)[]; plays: boolean[]; lufs: (number | null)[]; frames: number[][][] }[]) {
  // ponytail: a stem is "heard" in a band with >= 5% of the band's summed power (about 13 dB under it), judged over its active frames (>= 1% = -20 dB of its loudest frame); both are heuristics, and a stem is also buried when 30 dB or more under the section's loudness (power sum of the stems' LUFS; the real kawaii-bass song's quietest part sits 25 dB under; a stem that plays with null LUFS is not judged by this rule). A real masking model (per-band loudness, neighbouring-band spread) is the upgrade path
  // ponytail: "plays" comes from the score, but one note can span many sections (a whole vocal WAV on one sample note), so a section 20 dB+ under the stem's own loudest one, or silent while it sounds elsewhere, counts as a tail (kokoro-ga-aru's tails sat 23-40 dB under); a part turned down in just one section by velocity is missed
  const SHARE = 0.05, ACTIVE = 0.01, QUIET = 30, TAIL = 20, sum = (xs: number[]) => xs.reduce((t, v) => t + v, 0);
  return (parts[0]?.spans ?? []).map((_, i) => {
    const sounding = parts.filter((x) => x.spans[i]?.some((v) => v > 0));
    const bands = Object.fromEntries(BANDS.map((name, b) => {
      const total = sum(sounding.map((x) => x.spans[i]![b])), shares = total > 0 ? sounding.filter((x) => x.spans[i]![b] / total >= SHARE).sort((p, q) => q.spans[i]![b] - p.spans[i]![b]) : [];
      return [name, { db: dbOf(total), parts: Object.fromEntries(shares.map((x) => [x.id, Math.round(100 * x.spans[i]![b] / total)])) as Record<string, number> }];
    }));
    const level = 10 * Math.log10(sum(parts.map((x) => x.lufs[i]).filter((v) => v !== null).map((v) => 10 ** (v! / 10))));
    const buried = parts.filter((x) => {
      const top = Math.max(...x.lufs.map((v) => v ?? -Infinity)); // NaN below (never a tail) when the stem has no LUFS anywhere
      if (!x.plays[i] || top - (x.lufs[i] ?? -Infinity) >= TAIL) return false;
      if (x.lufs[i] !== null && level - x.lufs[i]! >= QUIET) return true;
      const fr = x.frames[i], tot = fr.map(sum), peak = Math.max(0, ...tot), on = fr.map((_, j) => j).filter((j) => tot[j] >= ACTIVE * peak && tot[j] > 0);
      return on.length > 0 && BANDS.every((_, b) => {
        const sh = on.map((j) => [fr[j][b], sum(parts.map((y) => y.frames[i][j][b]))]).filter(([, t]) => t > 0).map(([v, t]) => v / t);
        return !sh.length || sum(sh) / sh.length < SHARE;
      });
    }).map((x) => x.id);
    return { bands, buried };
  });
}
