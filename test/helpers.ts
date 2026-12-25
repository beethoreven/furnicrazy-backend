import { Filler, type Farewell, type ServerMessage, type SlimSnapshot, type Snapshot } from 'furnicrazy-core/protocol';
import type { PublishedNumbers } from '../src/numbers.ts';
import type { Line } from '../src/line.ts';
import { Room } from '../src/room.ts';
import { takeTurns } from '../src/turns.ts';

/** What a client has heard, with every snapshot filled up again. */
type Heard = Exclude<ServerMessage, SlimSnapshot> | Snapshot;
type Of<T extends Heard['t']> = Extract<Heard, { t: T }>;
export class Client implements Line {
  got: Heard[] = [];
  private filler = new Filler();
  closed: Farewell | null = null;
  id = 0;
  send = (message: ServerMessage) => {
    if (message.t === 'start') this.filler = new Filler();
    this.got.push(structuredClone(message.t === 'snap' ? this.filler.fill(message) : message));
  };
  isClear = () => true;
  close = (why: Farewell) => void (this.closed = why);
  all = <T extends Heard['t']>(t: T) => this.got.filter((m): m is Of<T> => m.t === t);
  last = <T extends Heard['t']>(t: T) => this.all(t).at(-1)!;
}

export function setUp(names = ['甲', '乙'], published?: PublishedNumbers) {
  const room = new Room('ABCDE', published);
  const clients = names.map((name) => {
    const c = new Client();
    c.id = room.join(c, name, undefined, 0) as number;
    return c;
  });
  let now = 0;
  const run = (seconds: number, each: () => void = () => {}) => {
    for (let i = 0; i < seconds * 30; i++) {
      now += 1 / 30;
      each();
      room.run(now);
      takeTurns([room], 2, now);
    }
  };
  const start = () => {
    for (const c of clients) room.receive(c.id, c, { t: 'ready', on: true });
    room.receive(clients[0]!.id, clients[0]!, { t: 'start' });
    takeTurns([room], 2, now);
  };
  return { room, clients, run, start, time: () => now };
}
