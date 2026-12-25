/** Allows a burst, then one more every `secondsPerUse`. Times are milliseconds, always of the same clock, whichever that is. */
export class Limiter {
  private stock: number;
  private last = performance.now();
  private readonly burst: number;
  private readonly secondsPerUse: number;

  constructor(burst: number, secondsPerUse: number) {
    this.burst = burst;
    this.secondsPerUse = secondsPerUse;
    this.stock = burst;
  }

  take(now = performance.now()) {
    if (this.left(now) < 1) return false;
    this.stock -= 1;
    return true;
  }

  /** Takes off what has been used already, also if that is more than there was. */
  charge(amount: number, now = performance.now()) {
    this.stock = this.left(now) - amount;
  }

  left(now = performance.now()) {
    // The first time asked for may be of another clock than the one read above.
    this.stock = Math.min(this.burst, this.stock + Math.max(0, now - this.last) / 1000 / this.secondsPerUse);
    this.last = now;
    return this.stock;
  }
}
