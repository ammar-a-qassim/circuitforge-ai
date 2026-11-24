import { describe, expect, it } from "vitest";
import { ceil125, measure, step125, valueAt, window } from "./measure";

const close = (a: number | null, b: number, rel = 1e-3) => {
  expect(a).not.toBeNull();
  expect(Math.abs(a! - b) / Math.abs(b)).toBeLessThan(rel);
};
const sample = (n: number, t1: number, f: (t: number) => number, jitter = false) => {
  const t: number[] = [], y: number[] = [];
  for (let i = 0; i <= n; i++) {
    // jitter -> NON-uniform steps, like SPICE output
    const x = jitter && i > 0 && i < n ? ((i + 0.4 * Math.sin(i * 12.9898)) / n) * t1 : (i / n) * t1;
    t.push(x); y.push(f(x));
  }
  return { t, y };
};

describe("measure", () => {
  it("sine: freq, RMS, mean, p-p (non-uniform sampling)", () => {
    const { t, y } = sample(20000, 10e-3, (x) => 1 + 2 * Math.sin(2 * Math.PI * 1000 * x), true);
    const s = measure(t, y)!;
    close(s.freq, 1000);
    close(s.mean, 1, 2e-3);
    close(s.rms, Math.sqrt(1 + 2 ** 2 / 2), 2e-3);
    close(s.pp, 4);
  });

  it("square wave with duty cycle: time-weighted mean, not sample mean", () => {
    // 25 % duty, but sampled 10x denser during the HIGH part
    const t: number[] = [], y: number[] = [];
    for (let p = 0; p < 10; p++) {
      // samples at both edges of each level so interpolation does not invent ramps
      for (let i = 0; i <= 100; i++) { t.push(p * 1e-3 + 1e-9 + (i / 100) * (0.25e-3 - 2e-9)); y.push(5); }
      for (let i = 0; i <= 10; i++) { t.push(p * 1e-3 + 0.25e-3 + 1e-9 + (i / 10) * (0.75e-3 - 2e-9)); y.push(0); }
    }
    const s = measure(t, y)!;
    close(s.mean, 1.25, 1e-3); // plain sample average would be ~4.5 V
    close(s.freq, 1000);
  });

  it("RC step: rise time 10-90 % = tau ln 9", () => {
    const tau = 1e-3;
    const { t, y } = sample(20000, 20 * tau, (x) => 5 * (1 - Math.exp(-x / tau)));
    const s = measure(t, y)!;
    close(s.rise, tau * Math.log(9));
    expect(s.freq).toBeNull();
    expect(s.overshoot!).toBeLessThan(0.01);
  });

  it("underdamped step: overshoot and ringing frequency", () => {
    const a = 1000, wd = 2 * Math.PI * 5000;
    const { t, y } = sample(100000, 12e-3, (x) =>  // long enough to settle (e^-12)
      1 - Math.exp(-a * x) * (Math.cos(wd * x) + (a / wd) * Math.sin(wd * x)));
    const s = measure(t, y)!;
    close(s.overshoot!, 100 * Math.exp((-a * Math.PI) / wd), 1e-2);
    close(s.freq, 5000, 2e-2);
  });

  it("overshoot of a record that ends mid-ring uses the second-half average", () => {
    const a = 1000, wd = 2 * Math.PI * 5000;
    // ends at 2 ms: residual ringing amplitude e^-2 = 13.5 %
    const { t, y } = sample(40000, 2e-3, (x) => 1 - Math.exp(-a * x) * (Math.cos(wd * x) + (a / wd) * Math.sin(wd * x)));
    close(measure(t, y)!.overshoot!, 100 * Math.exp((-a * Math.PI) / wd), 3e-2);
  });

  it("restricts to a window with interpolated edges", () => {
    const t = [0, 1, 2, 3], y = [0, 10, 20, 30];
    expect(window(t, y, 0.5, 2.5)).toEqual({ t: [0.5, 1, 2, 2.5], y: [5, 10, 20, 25] });
    const s = measure(t, y, 0.5, 2.5)!;
    expect(s.mean).toBeCloseTo(15);
    expect(measure(t, y, 5, 6)).toBeNull();
    expect(valueAt(t, y, 1.25)).toBeCloseTo(12.5);
  });

  it("flat trace has no frequency or rise", () => {
    const s = measure([0, 1, 2], [3, 3, 3])!;
    expect([s.pp, s.freq, s.rise, s.mean]).toEqual([0, null, null, 3]);
  });
});

describe("1-2-5 scales", () => {
  it("ceil125", () => {
    expect([0.7, 1, 1.01, 3, 7, 0.00042, 4e-4].map(ceil125)).toEqual([1, 1, 2, 5, 10, 0.0005, 0.0005]);
  });
  it("steps through the sequence across decades", () => {
    expect(step125(1, 1)).toBe(2);
    expect(step125(5, 1)).toBe(10);
    expect(step125(1, -1)).toBe(0.5);
    expect(step125(0.002, -1)).toBe(0.001);
    expect(step125(1e-3, -1)).toBe(5e-4);
  });
});
