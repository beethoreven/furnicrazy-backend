const DAY_MS = 86_400_000;
const MEGABYTE = 1e6;
/** How far a day may go over its limit, so that the matches that are being played then can come to their end. */
const GRACE = 1.1;

/** As much of a connection as it takes to see what has left through it. */
interface Outlet {
  readonly bytesWritten: number;
  once(event: 'close', then: () => void): unknown;
}

/** How much has been sent today. A new day begins at midnight UTC, and with every start of the server. */
export class Traffic {
  private readonly most: number;
  private day = 0;
  private sent = 0;
  /** The connections that are open, and how much of what has left through each of them is counted already. */
  private readonly open = new Map<Outlet, number>();

  constructor(megabytes: number) {
    this.most = megabytes * MEGABYTE;
  }

  add(bytes: number, now = Date.now()) {
    this.turn(now);
    this.sent += bytes;
  }

  /** From now on everything counts that leaves through this connection, whichever part of the program sends it. */
  watch(socket: Outlet) {
    this.open.set(socket, 0);
    socket.once('close', () => {
      this.count(socket);
      this.open.delete(socket);
    });
  }
  /** Counts what has left since the last time. */
  update(now = Date.now()) {
    for (const socket of this.open.keys()) this.count(socket, now);
  }
  private count(socket: Outlet, now?: number) {
    const counted = this.open.get(socket) ?? 0;
    const written = socket.bytesWritten || counted;
    this.add(written - counted, now);
    this.open.set(socket, written);
  }

  /** From here on no more matches begin. */
  isUsedUp(now = Date.now()) {
    this.turn(now);
    return this.sent >= this.most;
  }
  /** From here on nobody can stay. */
  isOver(now = Date.now()) {
    this.turn(now);
    return this.sent >= this.most * GRACE;
  }

  private turn(now: number) {
    const day = Math.floor(now / DAY_MS);
    if (day === this.day) return;
    this.day = day;
    this.sent = 0;
  }
}
