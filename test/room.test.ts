import { houses } from 'furnicrazy-core/content';
import type { World } from 'furnicrazy-core';
import type { Snapshot } from 'furnicrazy-core/protocol';
import { describe, expect, it } from 'vitest';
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
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'mode', value: 'babies' });
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'house', value: other });
    room.receive(clients[0]!.id, clients[0]!, { t: 'setting', id: 'house', value: 'own' });
    expect(clients[1]!.last('room').settings).toMatchObject({ mode: 'babies', house: other });
    start();
    run(1);
    expect(clients[1]!.last('start')).toMatchObject({ mode: 'babies', scene: { id: other } });
  });

  it('holds eight and hands the say on when the host leaves', () => {
    const { room, clients, run } = setUp(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(room.join(new Client(), '9', undefined, 0)).toBe('full');
    room.leave(clients[0]!.id, clients[0]!, 0);
    expect(clients[1]!.last('room').players.find((p) => p.host)!.id).toBe(clients[1]!.id);
    run(21);
    expect(clients[1]!.last('room').players).toHaveLength(7);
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
    expect(fresh.on.length).toBeGreaterThan(0);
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
    expect(clients[1]!.last('start').seconds).toBe(60);
    run(0.5);
    const { match } = room as unknown as { match: { world: World; seats: Map<number, { body: number }> } };
    const bodyOf = (i: number) => match.seats.get(clients[i]!.id)!.body;
    match.world.damage.push({ to: bodyOf(1), by: bodyOf(0), amount: 1, cause: 'test' });
    run(0.2);
    expect(clients.map((c) => [c.last('out').yours, c.last('snap').broke])).toEqual([[true, 1], [false, 0], [false, 0], [false, 0]]); // prettier-ignore
    run(57);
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
