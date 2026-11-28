'use strict';
// Internet speed in 5-minute windows (aligned to the clock: 10:00, 10:05, …), in megabytes.
const WINDOW = 5 * 60 * 1000;
const MAX_STEP = 5; // seconds; longer gaps (sleep) are not counted

class Net5 {
  constructor(keep = 24) {
    this.keep = keep;   // finished windows kept (24 × 5 min = 2 h)
    this.done = [];
    this.cur = null;
    this.lastT = null;
  }
  tick(downBps, upBps, now = Date.now()) {
    const slot = Math.floor(now / WINDOW) * WINDOW;
    if (!this.cur || this.cur.start !== slot) {
      if (this.cur && this.cur.covered >= 30) this.done.push(this.finish(this.cur));
      while (this.done.length > this.keep) this.done.shift();
      this.cur = { start: slot, downB: 0, upB: 0, covered: 0 };
    }
    if (this.lastT !== null && Number.isFinite(downBps) && Number.isFinite(upBps)) {
      const dt = Math.min(MAX_STEP, Math.max(0, (now - this.lastT) / 1000));
      this.cur.downB += downBps * dt;
      this.cur.upB += upBps * dt;
      this.cur.covered += dt;
    }
    this.lastT = now;
    return this.snapshot(now);
  }
  finish(w) {
    return {
      start: w.start,
      end: w.start + WINDOW,
      downMBps: w.downB / 1e6 / w.covered,
      upMBps: w.upB / 1e6 / w.covered,
      downMB: w.downB / 1e6,
      upMB: w.upB / 1e6,
      partial: w.covered < 290
    };
  }
  snapshot(now = Date.now()) {
    const c = this.cur;
    return {
      last: this.done.length ? this.done[this.done.length - 1] : null,
      current: c && c.covered > 0 ? { ...this.finish(c), elapsed: c.covered } : null,
      history: this.done.slice(),
      nextAt: c ? c.start + WINDOW : now
    };
  }
}

module.exports = { Net5, WINDOW };
