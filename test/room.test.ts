import { classic, houses, practiceHouse } from 'furnicrazy-core/content';
import type { World } from 'furnicrazy-core';
import type { Snapshot } from 'furnicrazy-core/protocol';
import { describe, expect, it, vi } from 'vitest';
import { PublishedNumbers } from '../src/numbers.ts';
import { takeTurns } from '../src/turns.ts';
import { Client, setUp } from './helpers.ts';

describe('lobby', () => {
  it('gives everybody a name of their own and the first one the say', () => {
    const { clients } = setUp(['小明', '小明', '  ', 'a\u202eb\u0000 c']);
    const { players } = clients[0]!.last('room');
    expect(players.map((p) => p.name)).toEqual(['小明', '小明2', '玩家', 'ab c']);
    expect(players.map((p) => p.host)).toEqual([true, false, false, false]);
  });

  it('tells a pick only to whoever picked', () => {
    const { room, clients } = setUp();
    room.receive(clients[0]!.id, clients[0]!, { t: 'pick', kind: 'sofa' });
    const before = clients[1]!.last('room').pick;
    room.receive(clients[0]!.id, clients[0]!, { t: 'pick', kind: 'fridge' });
    expect(clients[0]!.last('room').pick).toBe('fridge');
    expect(clients[1]!.last('room').pick).toBe(before);
    expect(JSON.stringify(clients[1]!.last('room').players)).not.toContain('fridge');
  });

  it('tells everybody of many changes at once, and in the end of the last one', () => {
    const { room, clients, run } = setUp();
    const [host, guest] = clients as [Client, Client];
    run(15);
    const before = host.all('room').length;
    const told = () => [host.all('room').length - before, host.last('room').players[1]!.ready];
    for (let i = 0; i < 101; i++) room.receive(guest.id, guest, { t: 'ready', on: i % 2 === 0 });
    expect(told()).toEqual([20, false]);
    run(0.6);
    expect(told()).toEqual([21, true]);
    // Nothing is told again that has not changed.
    room.receive(guest.id, guest, { t: 'ready', on: true });
    run(25);
    expect(told()).toEqual([21, true]);
    expect(host.got.at(-1)).toEqual({ t: 'here' });
  });

  it('refuses what is not furniture for players', () => {
    const { room, clients } = setUp();
    room.receive(clients[0]!.id, clients[0]!, { t: 'pick', kind: 'sofa' });
    room.receive(clients[0]!.id, clients[0]!, { t: 'pick', kind: 'bathtub' });
    expect(clients[0]!.last('room').pick).toBe('sofa');
  });

  it('starts only for the host, with everybody ready', () => {
    const { room, clients } = setUp();
    room.receive(clients[0]!.id, clients[0]!, { t: 'start' });
    expect(clients[0]!.all('start')).toEqual([]);
    room.receive(clients[1]!.id, clients[1]!, { t: 'ready', on: true });
    room.receive(clients[1]!.id, clients[1]!, { t: 'start' });
    expect(clients[0]!.all('start')).toEqual([]);
    room.receive(clients[0]!.id, clients[0]!, { t: 'start' });
    takeTurns([room], 1, 0);
    expect(clients.map((c) => c.all('start').length)).toEqual([1, 1]);
  });

  it('lets only the host change settings, within bounds', () => {
    const { room, clients } = setUp();
    room.receive(clients[1]!.id, clients[1]!, { t: 'setting', id: 'decoys', value: 'few' });
    expect(clients[0]!.last('room').settings.decoys).toBe('usual');
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'decoys', value: 'many' });
    expect(clients[1]!.last('room').settings.decoys).toBe('many');
  });

  it('plays the mode and the house that the host chose', () => {
    const other = houses.at(-1)!.scene.id;
    const { room, clients, run, start } = setUp();
    for (const id of ['pets', 'babies']) room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id, value: 'on' });
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'house', value: other });
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'house', value: 'own' });
    expect(clients[1]!.last('room').settings).toMatchObject({ babies: 'on', pets: 'on', house: other });
    start();
    run(1);
    expect(clients[1]!.last('start')).toMatchObject({ mode: 'classic+babies+pets', scene: { id: other } });
  });

  it('holds eight and hands the say on when the host leaves', () => {
    const { room, clients, run } = setUp(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(room.join(new Client(), '9', undefined, 0)).toBe('full');
    room.leave(clients[0]!.id, clients[0]!, 0);
    expect(clients[1]!.last('room').players.find((p) => p.host)!.id).toBe(clients[1]!.id);
    run(118);
    expect(clients[1]!.last('room').players).toHaveLength(8);
    run(3);
    expect(clients[1]!.last('room').players).toHaveLength(7);
  });
});

describe('the eight slots of a room', () => {
  const slotsOf = (client: Client) => client.last('room').players.map((p) => `${p.slot}:${p.computer ? '*' : ''}${p.name}`);
  it('take computers from the host, and whoever joins gets an empty one', () => {
    const { room, clients, run } = setUp(['甲', '乙']);
    const [host, guest] = clients as [Client, Client];
    room.receive(guest.id, guest, { t: 'slot', at: 2, computer: true });
    expect(slotsOf(host)).toEqual(['0:甲', '1:乙']);
    for (const at of [2, 4, 7]) room.receive(host.id, host, { t: 'slot', at, computer: true });
    // Neither onto somebody, nor twice, nor where there is no slot.
    for (const at of [0, 1, 4, 8]) room.receive(host.id, host, { t: 'slot', at, computer: true });
    expect(slotsOf(guest)).toEqual(['0:甲', '1:乙', '2:*1', '4:*2', '7:*3']);
    const third = new Client();
    third.id = room.join(third, '丙', undefined, 0) as number;
    expect(slotsOf(host)).toContain('3:丙');
    room.receive(host.id, host, { t: 'slot', at: 2, computer: false });
    room.receive(host.id, host, { t: 'slot', at: 0, computer: false });
    expect(slotsOf(host)).toEqual(['0:甲', '1:乙', '3:丙', '4:*2', '7:*3']);
    // The name that has become free is used again.
    room.receive(host.id, host, { t: 'slot', at: 6, computer: true });
    expect(slotsOf(host)).toContain('6:*1');
    // A place that somebody has left is empty again.
    room.leave(guest.id, guest, 0);
    run(121);
    expect(slotsOf(host).some((s) => s.startsWith('1:'))).toBe(false);
  });

  it('are full when computers sit in all the others', () => {
    const { room, clients } = setUp(['甲']);
    for (let at = 1; at < 8; at++) room.receive(clients[0]!.id, clients[0]!, { t: 'slot', at, computer: true });
    expect(room.join(new Client(), '乙', undefined, 0)).toBe('full');
    room.receive(clients[0]!.id, clients[0]!, { t: 'slot', at: 5, computer: false });
    expect(room.join(new Client(), '乙', undefined, 0)).toBeTypeOf('number');
  });

  it('let somebody start alone with computers, who play and get their points like everybody', () => {
    const { room, clients, run, start } = setUp(['甲']);
    start();
    expect(clients[0]!.all('start')).toEqual([]);
    for (const at of [1, 2, 3]) room.receive(clients[0]!.id, clients[0]!, { t: 'slot', at, computer: true });
    start();
    expect(clients[0]!.all('start')).toHaveLength(1);
    const { match } = room as unknown as { match: { world: World } };
    const began = new Map(match.world.bodies.filter((b) => b.actor).map((b) => [b.id, [b.x, b.y]]));
    expect(began.size).toBe(4);
    run(25);
    const moved = match.world.bodies.filter((b) => b.actor && Math.hypot(b.x - began.get(b.id)![0]!, b.y - began.get(b.id)![1]!) > 1);
    expect(moved.length + (4 - match.world.bodies.filter((b) => b.actor).length)).toBeGreaterThan(0);
    run(classic.seconds! - 15);
    const { places } = clients[0]!.last('over');
    expect(places.map((p) => p.name).toSorted()).toEqual(['1', '2', '3', '甲']);
    expect(
      places
        .filter((p) => p.computer)
        .map((p) => p.name)
        .toSorted(),
    ).toEqual(['1', '2', '3']);
    // They are still there for the next match.
    expect(slotsOf(clients[0]!)).toEqual(['0:甲', '1:*1', '2:*2', '3:*3']);
  });

  /** Two people and three computers, a second into the match. */
  const mixed = () => {
    const all = setUp(['甲', '乙']);
    for (const at of [2, 3, 4]) all.room.receive(all.clients[0]!.id, all.clients[0]!, { t: 'slot', at, computer: true });
    all.start();
    all.run(1);
    const { match } = all.room as unknown as { match: { world: World; remove(player: number): void } };
    return { ...all, match, left: () => match.world.bodies.filter((b) => b.actor).length };
  };

  it('are played to the end by the computers when everybody else is out: until the time is up, or one is left', () => {
    const { clients, run, match, left } = mixed();
    for (const c of clients) match.remove(c.id);
    const watcher = clients[1]!;
    for (let second = 0; second < classic.seconds! + 10 && watcher.all('over').length === 0; second++) {
      run(1);
      if (left() > 1 && match.world.tick < (classic.seconds! - 1) * 30) expect(watcher.all('over'), `after ${second} seconds`).toEqual([]);
    }
    const { places } = watcher.last('over');
    const whole = places.filter((p) => p.survived);
    expect(whole.length === 1 || match.world.tick === classic.seconds! * 30, `${whole.length} left after ${match.world.tick} ticks`).toBe(true);
    expect(whole.every((p) => p.computer)).toBe(true);
    // Whoever is out sees it all.
    expect(watcher.last('snap').tick).toBe(match.world.tick);
  });

  it('are not played on for nobody: once all people have left the room, the match ends', () => {
    const { room, clients, run, match } = mixed();
    room.receive(clients[0]!.id, clients[0]!, { t: 'leave' });
    match.remove(clients[1]!.id);
    run(1);
    // One is out, but still looks on.
    expect([room.isPlaying, match.world.over]).toEqual([true, false]);
    room.receive(clients[1]!.id, clients[1]!, { t: 'leave' });
    run(4);
    expect(room.isPlaying).toBe(false);
  });
});

describe('a room that nobody uses', () => {
  it('counts as idle although its pages are open and send empty inputs', () => {
    const { room, clients, run, start, time } = setUp();
    start();
    let seq = 0;
    run(30, () => room.receive(clients[0]!.id, clients[0]!, { t: 'in', seq: ++seq, mx: 0, my: 0 }));
    expect(room.idleFor(time())).toBeGreaterThan(28);
    room.receive(clients[0]!.id, clients[0]!, { t: 'in', seq: ++seq, mx: 1, my: 0 });
    expect(room.idleFor(time())).toBeLessThan(1);
  });
});

describe('beginning', () => {
  it('stays in the lobby and says why when the house does not hold what everybody has picked', () => {
    const { room, clients, run, start } = setUp(['1', '2', '3', '4', '5', '6', '7', '8']);
    for (const c of clients) room.receive(c.id, c, { t: 'pick', kind: 'sofa' });
    const tiny = structuredClone(practiceHouse.scene);
    tiny.zones = [
      { id: 'all', surface: tiny.surfaces[0]!.id, area: [...tiny.zones[0]!.area.slice(0, 2), 130, 130] as [number, number, number, number], max: 1 },
    ];
    Object.assign(room, { ownHouse: tiny, settings: { ...clients[0]!.last('room').settings, house: 'own' } });
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    start();
    run(1);
    quiet.mockRestore();
    expect(room.isPlaying).toBe(false);
    expect(clients[3]!.last('news').news).toEqual({ id: 'no_floor' });
    expect(clients[3]!.last('room')).toMatchObject({ phase: 'lobby', waiting: false });
    // Another house, and it goes on.
    Object.assign(room, { ownHouse: practiceHouse.scene });
    start();
    expect(room.isPlaying).toBe(true);
  });

  it('takes along whoever has just lost the connection, but nobody who has been away for longer', () => {
    const { room, clients, run, start, time } = setUp(['甲', '乙', '丙']);
    run(1);
    const [, second, third] = clients as [Client, Client, Client];
    room.leave(third.id, third, time());
    run(25);
    room.leave(second.id, second, time());
    room.receive(clients[0]!.id, clients[0]!, { t: 'slot', at: 5, computer: true });
    run(1);
    start();
    expect(room.isPlaying).toBe(true);
    const [back, late] = [new Client(), new Client()];
    expect(room.join(back, 'x', second.last('welcome').seat, time())).toBe(second.id);
    // Two people and a computer play.
    expect(back.last('start').left).toBe(3);
    expect(room.join(late, 'x', third.last('welcome').seat, time())).toBe('started');
    run(0.2);
    expect(back.last('snap').me).not.toBeNull();
  });
});

describe('a match that takes a lot of work', () => {
  /** Plays for ten seconds as if every tick took the processor 30 milliseconds. */
  const played = (isOwn: boolean) => {
    const { room, clients, run, start } = setUp();
    if (isOwn) expect(room.bring('house', clients[0]!.last('welcome').seat, JSON.stringify(houses[0]!.scene))).toEqual([]);
    const processor = vi.spyOn(process, 'threadCpuUsage').mockImplementation((before) => ({ user: before ? 30_000 : 0, system: 0 }));
    start();
    run(10);
    processor.mockRestore();
    return { ticks: clients[1]!.last('snap').tick, news: clients[1]!.all('news').map((m) => m.news) };
  };

  it('goes slower in a house that somebody has brought, which everybody there is told once', () => {
    const { ticks, news } = played(true);
    // 300 milliseconds at once, and 60 in every second.
    expect(ticks).toBeGreaterThan(26);
    expect(ticks).toBeLessThan(34);
    expect(news).toEqual([{ id: 'too_slow' }]);
  });

  it('does not go slower in a house of the game', () => {
    const { ticks, news } = played(false);
    expect(ticks).toBeGreaterThan(295);
    expect(news).toEqual([]);
  });
});

describe('the results', () => {
  const over = () => {
    const all = setUp();
    all.start();
    all.run(0.5);
    all.room.receive(all.clients[1]!.id, all.clients[1]!, { t: 'leave' });
    all.run(4);
    expect(all.clients[0]!.last('room').phase).toBe('results');
    return all;
  };

  it('let others in, and whoever has been away back in', () => {
    const { room, clients, run, time } = over();
    const next = new Client();
    expect(room.join(next, '丙', undefined, time())).toBeTypeOf('number');
    room.leave(clients[0]!.id, clients[0]!, time());
    run(40);
    const back = new Client();
    expect(room.join(back, 'x', clients[0]!.last('welcome').seat, time())).toBe(clients[0]!.id);
    expect(back.last('over').places).toHaveLength(2);
    expect(back.last('room').players.find((p) => p.host)!.id).toBe(clients[0]!.id);
  });

  it('give way to the lobby after a minute, also when nobody is there', () => {
    const { clients, run } = over();
    run(57);
    expect(clients[0]!.last('room').phase).toBe('results');
    run(5);
    expect(clients[0]!.last('room').phase).toBe('lobby');
    const other = over();
    other.room.leave(other.clients[0]!.id, other.clients[0]!, other.time());
    other.run(65);
    const guest = new Client();
    expect(other.room.join(guest, '丁', undefined, other.time())).toBeTypeOf('number');
    expect(guest.last('room').phase).toBe('lobby');
  });
});

describe('coming back', () => {
  it('works again and again, but not without end in a short time', () => {
    const { room, clients, start, run, time } = setUp();
    start();
    run(0.5);
    const { seat } = clients[1]!.last('welcome');
    const answers = Array.from({ length: 14 }, () => room.join(new Client(), 'x', seat, time()));
    expect(answers.slice(0, 12)).toEqual(Array(12).fill(clients[1]!.id));
    expect(answers.at(-1)).toBe('busy');
  });

  it('says why no match can begin, instead of waiting for nothing', () => {
    const { room, clients } = setUp();
    room.receive(clients[1]!.id, clients[1]!, { t: 'ready', on: true });
    room.receive(clients[0]!.id, clients[0]!, { t: 'start' });
    room.turnDown({ id: 'used_up' });
    room.turnDown({ id: 'used_up' });
    expect(clients[1]!.all('news').map((m) => m.news)).toEqual([{ id: 'used_up' }]);
    expect(clients[1]!.last('room').waiting).toBe(false);
  });
});

describe('leaving on purpose', () => {
  it('frees the place in the lobby at once, and the room when nobody is left', () => {
    const { room, clients, run } = setUp();
    room.receive(clients[1]!.id, clients[1]!, { t: 'leave' });
    run(0.1);
    expect(clients[0]!.last('room').players).toHaveLength(1);
    expect(room.emptySince).toBeNull();
    room.receive(clients[0]!.id, clients[0]!, { t: 'leave' });
    run(0.1);
    expect(room.emptySince).not.toBeNull();
  });

  it('breaks the furniture at once instead of keeping the others waiting', () => {
    const { room, clients, run, start, time } = setUp(['甲', '乙', '丙']);
    start();
    run(0.5);
    room.receive(clients[1]!.id, clients[1]!, { t: 'leave' });
    room.leave(clients[1]!.id, clients[1]!, time());
    run(0.2);
    expect(clients[0]!.last('out')).toMatchObject({ player: clients[1]!.id, left: 2 });
    room.receive(clients[2]!.id, clients[2]!, { t: 'leave' });
    run(4);
    expect(clients[0]!.last('over').places[0]).toMatchObject({ name: '甲', place: 1 });
  });

  it('is for good: nothing more is told, and nobody comes back to look on', () => {
    const { room, clients, run, start, time } = setUp(['甲', '乙', '丙']);
    start();
    run(0.5);
    room.receive(clients[1]!.id, clients[1]!, { t: 'leave' });
    const heard = clients[1]!.got.length;
    run(2);
    expect(clients[1]!.got).toHaveLength(heard);
    expect(room.join(new Client(), 'x', clients[1]!.last('welcome').seat, time())).toBe('started');
  });
});

describe('match', () => {
  it('moves by inputs, one per tick, and says which it has used', () => {
    const { room, clients, run, start } = setUp();
    start();
    const me = clients[0]!;
    run(0.2);
    const from = me.last('snap').me!;
    let seq = 0;
    // Four times as many inputs as ticks must not be four times as fast.
    run(1, () => {
      for (let i = 0; i < 4; i++) room.receive(me.id, me, { t: 'in', seq: ++seq, mx: 0, my: seq % 240 < 120 ? 1 : -1 });
    });
    const to = me.last('snap');
    expect(to.ack).toBeGreaterThan(0);
    expect(Math.hypot(to.me!.x - from.x, to.me!.y - from.y)).toBeLessThan(2.7);
  });

  it('says how many inputs wait needlessly, and when some come too late', () => {
    const { room, clients, run, start } = setUp();
    start();
    const me = clients[0]!;
    let seq = 0;
    const send = () => room.receive(me.id, me, { t: 'in', seq: ++seq, mx: 0, my: 0 });
    for (let i = 0; i < 5; i++) send();
    run(2, send);
    expect(me.last('snap').spare).toBeGreaterThanOrEqual(4);
    run(0.5);
    expect(me.last('snap').spare).toBe(-1);
  });

  it('does not let on who has lost the connection, and takes them back', () => {
    const { room, clients, run, start, time } = setUp(['甲', '乙', '丙']);
    start();
    run(1);
    const seat = clients[1]!.last('welcome').seat;
    const heard = clients.map((c) => c.all('room').length);
    room.leave(clients[1]!.id, clients[1]!, time());
    run(2);
    const back = new Client();
    expect(room.join(back, 'x', seat, time())).toBe(clients[1]!.id);
    expect(back.all('start')).toHaveLength(1);
    // Neither going nor coming back is told to anybody, and who comes back does not learn who else is away.
    room.leave(clients[0]!.id, clients[0]!, time());
    expect(clients.map((c) => c.all('room').length)).toEqual(heard);
    const again = new Client();
    room.leave(back.id || clients[1]!.id, back, time());
    room.join(again, 'x', seat, time());
    expect(again.last('room').players.map((p) => [p.here, p.ready, p.host])).toEqual([
      [true, true, true],
      [true, true, false],
      [true, true, false],
    ]);
    run(0.1);
    const fresh: Snapshot = again.all('snap')[0]!;
    expect(fresh.me).not.toBeNull();
    expect(fresh.me!.kind).toBe(again.last('room').pick);
    expect(room.join(new Client(), 'late', undefined, time())).toBe('started');
  });

  it('ends when the others stay away, with places, and returns to the lobby', () => {
    const { room, clients, run, start, time } = setUp(['甲', '乙', '丙']);
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'seconds', value: '0' });
    start();
    run(1);
    room.leave(clients[1]!.id, clients[1]!, time());
    run(1);
    room.leave(clients[2]!.id, clients[2]!, time());
    run(66);
    expect(clients[0]!.all('out').map((m) => [m.player, m.left])).toEqual([
      [clients[1]!.id, 2],
      [clients[2]!.id, 1],
    ]);
    expect(clients[0]!.last('over').places.map((p) => [p.name, p.place])).toEqual([
      ['甲', 1],
      ['丙', 2],
      ['乙', 2],
    ]);
    room.receive(clients[0]!.id, clients[0]!, { t: 'lobby' });
    expect(clients[0]!.last('room').phase).toBe('lobby');
  });

  it('can be left from the results by reloading: whoever comes back sees them, and the host can go on', () => {
    const { room, clients, run, start, time } = setUp();
    start();
    run(0.5);
    room.receive(clients[1]!.id, clients[1]!, { t: 'leave' });
    run(4);
    expect(clients[0]!.last('room').phase).toBe('results');
    room.leave(clients[0]!.id, clients[0]!, time());
    const back = new Client();
    room.join(back, 'x', clients[0]!.last('welcome').seat, time());
    expect(back.last('over').places).toEqual(clients[0]!.last('over').places);
    expect(back.last('room').phase).toBe('results');
    room.receive(clients[0]!.id, back, { t: 'lobby' });
    expect(back.last('room').phase).toBe('lobby');
  });

  it('does not listen to a connection that was replaced', () => {
    const { room, clients, run, start, time } = setUp();
    start();
    run(0.5);
    const back = new Client();
    room.join(back, 'x', clients[0]!.last('welcome').seat, time());
    room.receive(clients[0]!.id, clients[0]!, { t: 'in', seq: 9999, mx: 1, my: 0 });
    room.receive(clients[0]!.id, clients[0]!, { t: 'leave' });
    let seq = 0;
    run(1, () => room.receive(clients[0]!.id, back, { t: 'in', seq: ++seq, mx: 0, my: 0 }));
    expect(back.last('snap').ack).toBeGreaterThan(20);
    expect(back.last('snap').ack).toBeLessThan(100);
    expect(back.last('snap').me).not.toBeNull();
  });

  it('is won by points, and only whoever broke something is told that it counts for them', () => {
    const { room, clients, run, start } = setUp(['甲', '乙', '丙', '丁']);
    start();
    expect(clients[1]!.last('start').seconds).toBe(classic.seconds);
    run(0.5);
    const { match } = room as unknown as { match: { world: World; seats: Map<number, { body: number }> } };
    const bodyOf = (i: number) => match.seats.get(clients[i]!.id)!.body;
    match.world.damage.push({ to: bodyOf(1), by: bodyOf(0), amount: 1, cause: 'test' });
    run(0.2);
    expect(clients.map((c) => [c.last('out').yours, c.last('snap').broke])).toEqual([[true, 1], [false, 0], [false, 0], [false, 0]]); // prettier-ignore
    run(classic.seconds! - 3);
    expect(clients[1]!.all('over')).toEqual([]);
    run(6);
    expect(clients[1]!.all('over')).toHaveLength(1);
    const { places } = clients[1]!.last('over');
    expect(places.map((p) => p.place)).toEqual([1, 2, 2, 4]);
    expect(Object.fromEntries(places.map((p) => [p.name, [p.points, p.broke, p.survived]]))).toEqual({
      甲: [3, 1, true],
      丙: [2, 0, true],
      丁: [2, 0, true],
      乙: [0, 0, false],
    });
  });

  it('lets whoever is being repaired see no more than from where it broke, and brings it back', () => {
    const { room, clients, run, start } = setUp(['甲', '乙', '丙']);
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'repairs', value: 'on' });
    start();
    run(0.5);
    const { match } = room as unknown as { match: { world: World; seats: Map<number, { body: number }> } };
    const id = match.seats.get(clients[1]!.id)!.body;
    const seen = () => clients[1]!.all('snap').flatMap((m) => m.on).length;
    const before = seen();
    match.world.damage.push({ to: id, by: match.seats.get(clients[0]!.id)!.body, amount: 1, cause: 'test' });
    run(1);
    expect(clients[0]!.last('out')).toMatchObject({ yours: true, left: 3 });
    expect(clients[1]!.last('snap').back).toBeGreaterThan(1.5);
    expect(clients[1]!.last('snap').me).not.toBeNull();
    // Nothing new has come into sight.
    expect(seen()).toBe(before);
    // It still belongs to those who play, and talks to them.
    room.receive(clients[1]!.id, clients[1]!, { t: 'chat', text: '等我' });
    expect(clients[0]!.last('chat')).toMatchObject({ text: '等我', dead: false });
    run(2.5);
    expect(clients[1]!.last('snap')).toMatchObject({ back: null, me: { actor: { hidden: false } } });
    expect(clients[0]!.all('over')).toEqual([]);
  });

  it('ends when the time that the host has set is up', () => {
    const { room, clients, run, start } = setUp();
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'seconds', value: '180' });
    start();
    expect(clients[1]!.last('start').seconds).toBe(180);
    run(178);
    expect(clients[1]!.all('over')).toEqual([]);
    run(6);
    expect(clients[1]!.last('over').places.map((p) => p.place)).toEqual([1, 1]);
  });

  it('is played with the published numbers as they are when it starts', () => {
    const published = new PublishedNumbers('');
    const { room, clients, run, start } = setUp(undefined, published);
    published.current = { sofa: { speed: 1.5 } };
    start();
    expect(clients[1]!.last('start').numbers).toEqual({ sofa: { speed: 1.5 } });
    published.current = { sofa: { speed: 5 } };
    run(0.5);
    const { rules } = (room as unknown as { match: { rules: { kinds: Record<string, { speed: number }> } } }).match;
    expect(rules.kinds.sofa!.speed).toBe(1.5);
  });

  it('snapshots contain nothing that tells players from decoys', () => {
    const { clients, run, start } = setUp(['1', '2', '3', '4', '5', '6', '7', '8']);
    start();
    run(1);
    const fields = new Set(clients.flatMap((c) => c.all('snap')).flatMap((s) => s.on.map((b) => Object.keys(b).sort().join())));
    expect([...fields]).toEqual(['facing,id,kind,x,y,z']);
    for (const c of clients) expect(c.last('snap').me!.id).toBe(0);
  });
});

describe('chat', () => {
  it('is cleaned, limited, and the living do not hear the dead', () => {
    const { room, clients, run, start } = setUp(['甲', '乙', '丙']);
    room.receive(clients[0]!.id, clients[0]!, { t: 'chat', text: '  你好\n\u202e<b>x</b>  ' });
    expect(clients[1]!.last('chat')).toEqual({ t: 'chat', from: '甲', text: '你好 <b>x</b>', dead: false });
    for (let i = 0; i < 20; i++) room.receive(clients[1]!.id, clients[1]!, { t: 'chat', text: `${i}` });
    expect(clients[0]!.all('chat').filter((m) => m.from === '乙')).toHaveLength(5);
    start();
    run(0.5);
    // Reaches into the match to break one player's furniture.
    (room as unknown as { match: { remove(id: number): void } }).match.remove(clients[2]!.id);
    run(0.2);
    room.receive(clients[2]!.id, clients[2]!, { t: 'chat', text: '他在廚房' });
    expect(clients[2]!.last('chat')).toMatchObject({ text: '他在廚房', dead: true });
    expect(clients[0]!.all('chat').some((m) => m.text === '他在廚房')).toBe(false);
    expect(clients[2]!.last('snap').me).toBeNull();
  });
});
