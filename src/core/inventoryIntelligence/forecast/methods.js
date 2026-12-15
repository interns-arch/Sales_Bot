'use strict';
// M9 — forecasting methods (docs/inventory-intelligence/INVENTORY_FORMULAS.md, M9).
//
// Every method takes the weekly series y[0..n-1] and returns
//   fitted[t]  the forecast for week t made with weeks 0..t-1 only (null when
//              there was nothing to go on yet) — so comparing fitted[t] with
//              y[t] is an honest one-step-ahead test, no peeking;
//   next       the forecast for the week after the series (per week).
// Forecasts are never negative. Pure functions, no I/O.

const pos = (v) => (v > 0 ? v : 0);

// Moving average of the last n weeks (fewer at the start, none before week 1).
function ma(y, { n = 3 } = {}) {
  const fitted = y.map((_, t) => {
    if (t === 0) return null;
    const w = y.slice(Math.max(0, t - n), t);
    return w.reduce((s, v) => s + v, 0) / w.length;
  });
  const last = y.slice(Math.max(0, y.length - n));
  return { fitted, next: last.length ? last.reduce((s, v) => s + v, 0) / last.length : 0 };
}

// Simple exponential smoothing. Level starts at week 0's value.
function ses(y, { alpha = 0.2 } = {}) {
  const fitted = [];
  let level = null;
  for (const v of y) {
    fitted.push(level);
    level = level == null ? v : alpha * v + (1 - alpha) * level;
  }
  return { fitted, next: level == null ? 0 : pos(level) };
}

// Holt with a damped trend (phi): a straight trend is not let run away.
// Level starts at week 0, trend at week1 − week0.
function holt(y, { alpha = 0.3, beta = 0.1, phi = 0.9 } = {}) {
  const fitted = [];
  let level = null;
  let trend = 0;
  y.forEach((v, t) => {
    if (t === 0) {
      fitted.push(null);
      level = v;
      return;
    }
    if (t === 1) trend = v - y[0];
    const f = level + phi * trend;
    fitted.push(pos(f));
    const prev = level;
    level = alpha * v + (1 - alpha) * (prev + phi * trend);
    trend = beta * (level - prev) + (1 - beta) * phi * trend;
  });
  return { fitted, next: level == null ? 0 : pos(level + phi * trend) };
}

// Croston: demand size z and interval p, both updated only in weeks with
// demand. Forecast per week = z / p. Nothing before the first demand.
// sba: Syntetos–Boylan correction, × (1 − alpha / 2).
function croston(y, { alpha = 0.1, sba = false } = {}) {
  const fitted = [];
  let z = null;
  let p = null;
  let since = 0;
  const f = () => (z == null ? null : (sba ? 1 - alpha / 2 : 1) * (z / p));
  y.forEach((v, t) => {
    fitted.push(f());
    since++;
    if (v > 0) {
      if (z == null) {
        z = v;
        p = t + 1; // weeks from the start to the first demand
      } else {
        z = z + alpha * (v - z);
        p = p + alpha * (since - p);
      }
      since = 0;
    }
  });
  return { fitted, next: f() == null ? 0 : f() };
}
const sba = (y, o = {}) => croston(y, { ...o, sba: true });

// TSB (Teunter–Syntetos–Babai): probability of demand d updated every week,
// size z only in weeks with demand; forecast = d × z. A part that stops
// selling sees its forecast fall, where Croston's stays put.
function tsb(y, { alpha = 0.1, beta = 0.1 } = {}) {
  const fitted = [];
  let z = null;
  let d = null;
  y.forEach((v, t) => {
    fitted.push(z == null ? null : d * z);
    if (z == null) {
      if (v > 0) {
        z = v;
        d = 1 / (t + 1);
      }
      return;
    }
    d = d + beta * ((v > 0 ? 1 : 0) - d);
    if (v > 0) z = z + alpha * (v - z);
  });
  return { fitted, next: z == null ? 0 : d * z };
}

module.exports = { ma, ses, holt, croston, sba, tsb };
