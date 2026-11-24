// Oscilloscope measurements on sampled waveforms.
// SPICE output is NOT uniformly sampled, so mean/RMS are time-weighted
// (trapezoidal integration), never plain sample averages.

export interface Stats {
  min: number;
  max: number;
  pp: number;
  mean: number;
  rms: number;
  /** from rising mid-level crossings with 10 % hysteresis; null if < 2 full periods */
  freq: number | null;
  period: number | null;
  /** 10 %→90 % of (min..max) on the first rising edge; null if none */
  rise: number | null;
  /** (max - final) / (final - initial) in %, for step-like responses; null otherwise */
  overshoot: number | null;
}

/** Linear interpolation at time x (clamped to the record). t must be ascending. */
export function valueAt(t: number[], y: number[], x: number): number {
  const n = t.length;
  if (n === 0) return NaN;
  if (x <= t[0]) return y[0];
  if (x >= t[n - 1]) return y[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= x) lo = mid; else hi = mid; }
  const dt = t[hi] - t[lo];
  return dt === 0 ? y[lo] : y[lo] + ((y[hi] - y[lo]) * (x - t[lo])) / dt;
}

/** Samples inside [t0, t1], with interpolated samples added exactly at both edges. */
export function window(t: number[], y: number[], t0: number, t1: number): { t: number[]; y: number[] } {
  const a = Math.max(t0, t[0] ?? 0), b = Math.min(t1, t[t.length - 1] ?? 0);
  if (!(b > a)) return { t: [], y: [] };
  const wt = [a], wy = [valueAt(t, y, a)];
  for (let i = 0; i < t.length; i++) if (t[i] > a && t[i] < b) { wt.push(t[i]); wy.push(y[i]); }
  wt.push(b); wy.push(valueAt(t, y, b));
  return { t: wt, y: wy };
}

function crossing(t0: number, y0: number, t1: number, y1: number, level: number): number {
  return y1 === y0 ? t1 : t0 + ((level - y0) * (t1 - t0)) / (y1 - y0);
}

export function measure(t: number[], y: number[], t0 = -Infinity, t1 = Infinity): Stats | null {
  const w = window(t, y, t0, t1);
  const n = w.t.length;
  if (n < 2) return null;
  let min = Infinity, max = -Infinity, area = 0, area2 = 0;
  for (let i = 0; i < n; i++) {
    min = Math.min(min, w.y[i]); max = Math.max(max, w.y[i]);
    if (i) {
      const dt = w.t[i] - w.t[i - 1];
      area += ((w.y[i] + w.y[i - 1]) / 2) * dt;
      area2 += ((w.y[i] ** 2 + w.y[i - 1] ** 2) / 2) * dt;
    }
  }
  const dur = w.t[n - 1] - w.t[0];
  const pp = max - min;
  const stats: Stats = { min, max, pp, mean: area / dur, rms: Math.sqrt(area2 / dur),
                         freq: null, period: null, rise: null, overshoot: null };
  if (pp < 1e-12 * Math.max(1, Math.abs(max))) return stats;

  // frequency: rising crossings of the mid level, re-armed only below mid - hysteresis
  const mid = (min + max) / 2, hyst = 0.1 * pp;
  const rising: number[] = [];
  let armed = w.y[0] < mid - hyst;
  for (let i = 1; i < n; i++) {
    if (w.y[i] < mid - hyst) armed = true;
    if (armed && w.y[i - 1] < mid && w.y[i] >= mid) {
      rising.push(crossing(w.t[i - 1], w.y[i - 1], w.t[i], w.y[i], mid));
      armed = false;
    }
  }
  if (rising.length >= 3) {
    stats.period = (rising[rising.length - 1] - rising[0]) / (rising.length - 1);
    stats.freq = 1 / stats.period;
  }

  // rise time on the first rising edge
  const l10 = min + 0.1 * pp, l90 = min + 0.9 * pp;
  let t10: number | null = null;
  for (let i = 1; i < n; i++) {
    if (t10 === null) {
      if (w.y[i - 1] < l10 && w.y[i] >= l10) t10 = crossing(w.t[i - 1], w.y[i - 1], w.t[i], w.y[i], l10);
      if (t10 === null) continue;
    }
    if (w.y[i - 1] < l90 && w.y[i] >= l90) { stats.rise = crossing(w.t[i - 1], w.y[i - 1], w.t[i], w.y[i], l90) - t10; break; }
    if (w.y[i] < l10) t10 = null; // fell back before reaching 90 %: not this edge
  }

  // Overshoot for step-like records. Final level: the last sample for monotonic settling;
  // for ringing records (a frequency was found) the time-average of the second half,
  // since the last sample may sit anywhere on a still-decaying oscillation.
  let final = w.y[n - 1];
  if (stats.freq !== null) {
    const half = window(w.t, w.y, w.t[0] + dur / 2, w.t[n - 1]);
    let a = 0;
    for (let i = 1; i < half.t.length; i++) a += ((half.y[i] + half.y[i - 1]) / 2) * (half.t[i] - half.t[i - 1]);
    final = a / (dur / 2);
  }
  const step = final - w.y[0];
  if (step > 0.3 * pp) stats.overshoot = Math.max(0, ((max - final) / step) * 100);
  return stats;
}

// ------------------------------------------------------------ 1-2-5 scales

/** Smallest value of the 1-2-5 sequence that is >= v. */
export function ceil125(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 1;
  const e = Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) {
    const c = m * 10 ** e;
    if (c >= v * (1 - 1e-9)) return Number(c.toPrecision(6));
  }
  return 10 ** (e + 1);
}

/** Next (dir=+1) or previous (dir=-1) step in the 1-2-5 sequence. */
export function step125(v: number, dir: 1 | -1): number {
  const e = Math.floor(Math.log10(v) + 1e-9);
  const m = Number((v / 10 ** e).toPrecision(3));
  const seq = [1, 2, 5];
  let i = seq.indexOf(m);
  if (i < 0) return ceil125(v);
  i += dir;
  const exp = i < 0 ? e - 1 : i > 2 ? e + 1 : e;
  return Number((seq[(i + 3) % 3] * 10 ** exp).toPrecision(6));
}
