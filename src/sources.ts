import type { IncomingHttpHeaders } from 'node:http';
import { Limiter } from './limiter.ts';

/** Where a request comes from. */
export interface Source {
  /** One address. A household shares the first half of an IPv6 address. */
  home: string;
  /** The first three eighths of an IPv6 address, which may belong to one customer as a whole. Otherwise the same as `home`. */
  network: string;
}

/**
 * Null if it is not known, as in local use. The service in front of this server writes this field itself; `x-forwarded-for`
 * also contains whatever the other side has written into it.
 */
export function sourceOf(headers: IncomingHttpHeaders): Source | null {
  const address = headers['cf-connecting-ip'];
  if (typeof address !== 'string' || address === '') return null;
  if (!address.includes(':')) return { home: address, network: address };
  // Two colons stand for as many zeros as are missing.
  const [front = [], back] = address.split('::').map((half) => half.split(':').filter(Boolean));
  const zeros = back ? Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0') : [];
  const groups = [...front, ...zeros, ...(back ?? [])].map((group) => Number.parseInt(group, 16).toString(16));
  return { home: groups.slice(0, 4).join(':'), network: groups.slice(0, 3).join(':') };
}

/** Requests of any kind that one network may make in a day. A page that is open all day long needs a few hundred. */
const MOST_A_DAY = 10_000;
/** Connections and new rooms that one network may begin: so many at once, and then as many in a minute. */
const MOST_A_MINUTE = { connections: 120, rooms: 5 };
/** Homes of one network that may use up their connections at the same time. */
const HOMES = 2;
/** With more of them than ever play, those who have no connection are forgotten. */
const MOST_KNOWN = 5000;
const DAY_MS = 86_400_000;

interface Visits {
  /** Open connections of every home. */
  open: Map<string, number>;
  connections: Limiter;
  rooms: Limiter;
  today: number;
}
const aMinute = (most: number) => new Limiter(most, 60 / most);

/** What everybody who comes to the server may do, by where they come from. Whoever comes from nowhere known may do everything. */
export class Sources {
  private readonly known = new Map<string, Visits>();
  private readonly mostPerHome: number;
  private day = 0;

  constructor(mostPerHome: number) {
    this.mostPerHome = mostPerHome;
  }

  /** Counts a request. False if there have been too many today. */
  mayAsk(source: Source | null, most = MOST_A_DAY, now = Date.now()): boolean {
    return !source || ++this.visitsOf(source, now).today <= most;
  }
  mayConnect = (source: Source | null) => !source || this.visitsOf(source).connections.take();
  mayOpenRoom = (source: Source | null) => !source || this.visitsOf(source).rooms.take();

  /** Takes one of the connections that a source may have at the same time. False if it has all of them. */
  enter(source: Source | null): boolean {
    if (!source) return true;
    const { open } = this.visitsOf(source);
    const here = open.get(source.home) ?? 0;
    const inAll = [...open.values()].reduce((sum, n) => sum + n, 0);
    if (here >= this.mostPerHome || inAll >= this.mostPerHome * HOMES) return false;
    open.set(source.home, here + 1);
    return true;
  }
  leave(source: Source | null) {
    if (!source) return;
    const { open } = this.visitsOf(source);
    const left = (open.get(source.home) ?? 0) - 1;
    if (left > 0) open.set(source.home, left);
    else open.delete(source.home);
  }

  private visitsOf({ network }: Source, now = Date.now()): Visits {
    const day = Math.floor(now / DAY_MS);
    if (day !== this.day || this.known.size > MOST_KNOWN) this.beginAnew(day);
    let visits = this.known.get(network);
    if (!visits) this.known.set(network, (visits = { open: new Map(), connections: aMinute(MOST_A_MINUTE.connections), rooms: aMinute(MOST_A_MINUTE.rooms), today: 0 })); // prettier-ignore
    return visits;
  }
  /** Forgets everybody but those who are connected. */
  private beginAnew(day: number) {
    this.day = day;
    for (const [network, visits] of this.known) {
      if (visits.open.size > 0) visits.today = 0;
      else this.known.delete(network);
    }
  }
}
