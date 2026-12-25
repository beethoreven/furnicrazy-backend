const DAY_MS = 86_400_000;
const MEGABYTE = 1e6;

/** How much has been sent today. A new day begins at midnight UTC, and with every start of the server. */
export class Traffic {
  private readonly most: number;
  private day = 0;
  private sent = 0;

  constructor(megabytes: number) {
    this.most = megabytes * MEGABYTE;
  }

  add(bytes: number, now = Date.now()) {
    this.turn(now);
    this.sent += bytes;
  }

  isUsedUp(now = Date.now()) {
    this.turn(now);
    return this.sent >= this.most;
  }

  private turn(now: number) {
    const day = Math.floor(now / DAY_MS);
    if (day === this.day) return;
    this.day = day;
    this.sent = 0;
  }
}
