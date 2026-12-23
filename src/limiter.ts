/** Allows a burst, then one more every `secondsPerUse`. */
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
    this.stock = Math.min(this.burst, this.stock + (now - this.last) / 1000 / this.secondsPerUse);
    this.last = now;
    if (this.stock < 1) return false;
    this.stock -= 1;
    return true;
  }
}
