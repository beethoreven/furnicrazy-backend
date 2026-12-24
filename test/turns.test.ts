import { describe, expect, it } from 'vitest';
import type { Room } from '../src/room.ts';
import { takeTurns } from '../src/turns.ts';
import { setUp } from './helpers.ts';

/** Several rooms on one clock, with at most `most` matches at once, of a minute each. */
function rooms(count: number, most: number) {
  const all = Array.from({ length: count }, () => setUp());
  for (const { room, clients } of all) room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'seconds', value: '60' });
  let now = 0;
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 30; i++) {
      now += 1 / 30;
      for (const { room } of all) room.run(now);
      takeTurns(
        all.map((r) => r.room),
        most,
        now,
      );
    }
  };
  const ask = (i: number) => {
    const { room, clients } = all[i]!;
    for (const c of clients) room.receive(c.id, c, { t: 'ready', on: true });
    room.receive(clients[0]!.id, clients[0]!, { t: 'start' });
  };
  const send = (i: number, message: Parameters<Room['receive']>[2]) => all[i]!.room.receive(all[i]!.clients[0]!.id, all[i]!.clients[0]!, message);
  const playing = () => all.flatMap(({ room }, i) => (room.isPlaying ? [i] : []));
  const told = (i: number) => all[i]!.clients[1]!.last('queue');
  return { all, run, ask, send, playing, told };
}

describe('taking turns', () => {
  it('begins in the order in which the hosts asked, and tells the others how long it takes at most', () => {
    const { run, ask, playing, told } = rooms(5, 2);
    run(0.1);
    for (const i of [3, 0, 4, 1, 2]) {
      ask(i);
      run(0.5);
    }
    expect(playing()).toEqual([0, 3]);
    // Sixty seconds and three to see how it ended, of which a second and a half and more have passed.
    expect([4, 1, 2].map((i) => told(i).ahead)).toEqual([0, 1, 2]);
    const waits = [4, 1, 2].map((i) => told(i).seconds!);
    expect(waits[0]).toBeGreaterThan(55);
    expect(waits[0]).toBeLessThanOrEqual(63);
    expect(waits[1]).toBeGreaterThanOrEqual(waits[0]!);
    expect(waits[2]).toBeGreaterThan(waits[0]! + 55);
    run(63);
    expect(playing()).toEqual([1, 4]);
    run(64);
    expect(playing()).toEqual([2]);
  });

  it('lets others pass while somebody is not ready, and forgets the wish when the host takes it back', () => {
    const { all, run, ask, send, playing } = rooms(3, 1);
    run(0.1);
    ask(0);
    run(0.1);
    ask(1);
    run(0.1);
    ask(2);
    run(0.1);
    const { room, clients } = all[1]!;
    room.receive(clients[1]!.id, clients[1]!, { t: 'ready', on: false });
    run(64);
    expect(playing()).toEqual([2]);
    room.receive(clients[1]!.id, clients[1]!, { t: 'ready', on: true });
    expect(clients[1]!.last('room').waiting).toBe(true);
    send(1, { t: 'stay' });
    expect(clients[1]!.last('room').waiting).toBe(false);
    run(70);
    expect(playing()).toEqual([]);
  });

  it('ends a match without a limit in which nobody does anything, but only when others wait', () => {
    const { all, run, ask, send, playing, told } = rooms(2, 1);
    send(0, { t: 'setting', id: 'seconds', value: '0' });
    run(0.1);
    ask(0);
    run(400);
    expect(playing()).toEqual([0]);
    send(0, { t: 'in', seq: 1, mx: 1, my: 0 });
    ask(1);
    run(200);
    expect(playing()).toEqual([0]);
    expect(told(1)).toMatchObject({ ahead: 0, seconds: null });
    run(110);
    expect(playing()).toEqual([1]);
    expect(all[0]!.clients[0]!.last('over').places).toHaveLength(2);
  });

  it('forgets the wish of a host who has left', () => {
    const { all, run, ask, playing } = rooms(2, 1);
    run(0.1);
    ask(0);
    run(0.1);
    ask(1);
    run(0.1);
    const { room, clients } = all[1]!;
    room.leave(clients[0]!.id, clients[0]!, 1);
    expect(clients[1]!.last('room')).toMatchObject({ waiting: false });
    room.join(clients[0]!, 'back again', undefined, 2);
    room.receive(clients[1]!.id, clients[1]!, { t: 'ready', on: true });
    run(70);
    expect(playing()).toEqual([]);
  });

  it('does not wait for a room that everybody has left', () => {
    const { all, run, ask, told } = rooms(3, 1);
    run(0.1);
    for (const i of [0, 1, 2]) {
      ask(i);
      run(0.1);
    }
    run(1.5);
    expect(told(2).ahead).toBe(1);
    for (const c of all[1]!.clients) all[1]!.room.leave(c.id, c, 2);
    run(1.5);
    expect(told(2).ahead).toBe(0);
  });
});
