import { fingerprint, PUBLISHED } from 'furnicrazy-core/content';
import type { AddressInfo } from 'node:net';
import { Packr } from 'msgpackr';
import { CORE_VERSION, PROTOCOL, type ClientMessage, type ServerMessage } from 'furnicrazy-core/protocol';
import { practiceHouse } from 'furnicrazy-core/content';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { Accounts } from '../src/accounts.ts';
import { startServer } from '../src/server.ts';

const packr = new Packr({ useRecords: false });
const page = 'http://localhost:5173';
const accounts = { googleClientId: 'page', permittedUsers: ['owner@example.com'], sessionSecret: 'x'.repeat(40) };
const passFor = (email: string) => `Bearer ${new Accounts(accounts).issue({ sub: '1', email })}`;
let server: ReturnType<typeof startServer>;
let address = '';

beforeAll(async () => {
  server = startServer({
    port: 0,
    origins: [page],
    maxMatches: 8,
    maxConnections: 20,
    maxPerAddress: 4,
    maxDailyMegabytes: 1000,
    numbersAddress: '',
    accounts,
  });
  await new Promise((done) => server.http.once('listening', done));
  address = `127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
afterAll(() => server.stop());

function connect(origin = page, headers: Record<string, string> = {}) {
  const socket = new WebSocket(`ws://${address}/ws`, { origin, headers });
  const got: ServerMessage[] = [];
  socket.on('message', (data) => got.push(packr.unpack(data as Buffer)));
  const until = async <T extends ServerMessage['t']>(t: T, seconds = 3) => {
    for (let i = 0; i < seconds * 100; i++) {
      const found = got.findLast((m) => m.t === t);
      if (found) return found as Extract<ServerMessage, { t: T }>;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no "${t}" in ${JSON.stringify(got.map((m) => m.t))}`);
  };
  const opened = new Promise<boolean>((done) => {
    socket.on('open', () => done(true));
    socket.on('error', () => done(false));
  });
  const send = (message: ClientMessage) => socket.send(packr.pack(message));
  const hello = (more: Partial<Extract<ClientMessage, { t: 'hello' }>> = {}) =>
    send({ t: 'hello', protocol: PROTOCOL, core: CORE_VERSION, name: '甲', ...more });
  return { socket, got, until, opened, send, hello };
}

describe('server', () => {
  it('answers that it is awake, and which numbers it uses', async () => {
    const response = await fetch(`http://${address}/health`);
    const said = (await response.json()) as object;
    expect(said).toMatchObject({ ok: true, core: CORE_VERSION, numbers: fingerprint(PUBLISHED) });
    // Nothing from which anybody could tell when somebody plays.
    expect(Object.keys(said).toSorted()).toEqual(['core', 'followsNumbers', 'numbers', 'ok', 'protocol', 'signIn']);
    const numbers = await fetch(`http://${address}/numbers`, { headers: { origin: page } });
    expect(await numbers.json()).toEqual({ numbers: fingerprint(PUBLISHED) });
    expect((await fetch(`http://${address}/numbers`)).status).toBe(404);
  });

  it('plays a match between two real connections', async () => {
    const a = connect();
    const b = connect();
    expect(await a.opened).toBe(true);
    a.hello();
    const { room } = await a.until('welcome');
    expect(await b.opened).toBe(true);
    b.hello({ room, name: '乙' });
    await b.until('welcome');
    b.send({ t: 'ready', on: true });
    await new Promise((r) => setTimeout(r, 50));
    a.send({ t: 'start' });
    await Promise.all([a.until('start'), b.until('start')]);
    const before = (await a.until('snap')).tick;
    await new Promise((r) => setTimeout(r, 1000));
    const ticks = (await a.until('snap')).tick - before;
    expect(ticks).toBeGreaterThan(24);
    expect(ticks).toBeLessThan(36);
    a.socket.close();
    b.socket.close();
  });

  it('takes a house from the host only, and says what is wrong with one', async () => {
    const host = connect();
    await host.opened;
    host.hello();
    const { room, seat } = await host.until('welcome');
    const bring = async (body: string, as = seat, origin = page) => {
      const response = await fetch(`http://${address}/rooms/${room}/house`, { method: 'POST', body, headers: { 'x-seat': as, origin } });
      return [response.status, ((await response.json()) as { issues?: string[] }).issues];
    };
    const mine = JSON.stringify({ ...practiceHouse.scene, name: '我家' });
    expect(await bring(mine, 'someone else')).toEqual([403, []]);
    expect((await bring(mine, seat, 'https://elsewhere.example'))[0]).toBe(404);
    expect(await bring('{')).toEqual([422, ['the file is not valid JSON']]);
    expect((await bring(mine))[0]).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    const last = host.got.findLast((m) => m.t === 'room')!;
    expect(last).toMatchObject({ ownHouse: '我家', settings: { house: 'own' } });
    host.socket.close();
  });

  it('takes tuned numbers only from a host who may use the back office, and everybody plays with them', async () => {
    const [host, guest] = [connect(), connect()];
    await host.opened;
    host.hello();
    const { room, seat } = await host.until('welcome');
    await guest.opened;
    guest.hello({ room, name: '乙' });
    const other = await guest.until('welcome');
    const bring = async (numbers: unknown, as = seat, authorization = passFor('owner@example.com')) => {
      const body = JSON.stringify({ format: 'tuning', formatVersion: 1, name: '快一點', numbers });
      const response = await fetch(`http://${address}/rooms/${room}/numbers`, { method: 'POST', body, headers: { 'x-seat': as, origin: page, authorization } });
      return [response.status, ((await response.json()) as { issues?: string[] }).issues];
    };
    for (const pass of ['', 'Bearer abc', passFor('stranger@example.com')]) expect(await bring({ vacuum: { speed: 4 } }, seat, pass)).toEqual([401, []]);
    // However often somebody else tries, it does not use up what the host may bring.
    for (let i = 0; i < 20; i++) expect(await bring({ vacuum: { speed: 4 } }, other.seat)).toEqual([403, []]);
    expect(await bring({ vacuum: { speed: 400 } })).toEqual([422, ['vacuum.speed: must be from 0.5 to 6']]);
    expect(await bring({ vacuum: { speed: 4 } })).toEqual([200, []]);
    guest.send({ t: 'ready', on: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(guest.got.findLast((m) => m.t === 'room')).toMatchObject({ ownNumbers: '快一點', settings: { numbers: 'own' } });
    host.send({ t: 'start' });
    expect((await host.until('start')).numbers).toEqual({ vacuum: { speed: 4 } });
    expect((await guest.until('start')).numbers).toEqual({ vacuum: { speed: 4 } });
    host.socket.close();
    guest.socket.close();
  });

  it('opens any number of rooms, and lets matches take turns', async () => {
    const small = startServer({
      port: 0,
      origins: [page],
      maxMatches: 1,
      maxConnections: 6,
      maxPerAddress: 6,
      maxDailyMegabytes: 1000,
      numbersAddress: '',
      accounts,
    });
    await new Promise((done) => small.http.once('listening', done));
    const usual = address;
    address = `127.0.0.1:${(small.http.address() as AddressInfo).port}`;
    const pair = async () => {
      const [a, b] = [connect(), connect()];
      await a.opened;
      a.hello();
      const { room } = await a.until('welcome');
      await b.opened;
      b.hello({ room, name: '乙' });
      await b.until('welcome');
      b.send({ t: 'ready', on: true });
      await new Promise((r) => setTimeout(r, 50));
      a.send({ t: 'start' });
      return [a, b] as const;
    };
    try {
      // Whoever opens rooms and leaves them again does not use them up.
      for (let i = 0; i < 12; i++) {
        const passing = connect();
        await passing.opened;
        passing.hello();
        await passing.until('welcome');
        passing.send({ t: 'leave' });
        passing.socket.close();
        await new Promise((done) => passing.socket.once('close', done));
      }
      const first = await pair();
      await first[0].until('start');
      const second = await pair();
      expect(await second[1].until('queue')).toMatchObject({ ahead: 0 });
      expect(second[1].got.findLast((m) => m.t === 'room')).toMatchObject({ phase: 'lobby', waiting: true });
      expect([...small.rooms.values()].filter((r) => r.isPlaying)).toHaveLength(1);
      for (const c of first) c.send({ t: 'leave' });
      await second[1].until('start', 6);
      const extra = [connect(), connect(), connect()];
      await Promise.all(extra.map((c) => c.opened));
      expect((await extra[2]!.until('bye')).why).toBe('busy');
      for (const c of [...first, ...second, ...extra]) c.socket.close();
    } finally {
      address = usual;
      await small.stop();
    }
  }, 15_000);

  it('goes on when somebody who is turned away sends nonsense, and when a room breaks', async () => {
    const small = startServer({
      port: 0,
      origins: [page],
      maxMatches: 1,
      maxConnections: 1,
      maxPerAddress: 1,
      maxDailyMegabytes: 1000,
      numbersAddress: '',
      accounts,
    });
    await new Promise((done) => small.http.once('listening', done));
    const usual = address;
    address = `127.0.0.1:${(small.http.address() as AddressInfo).port}`;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const first = connect();
      await first.opened;
      first.hello();
      const { room } = await first.until('welcome');
      const second = connect();
      await second.opened;
      const gone = new Promise((done) => second.socket.once('close', done));
      // A frame that no client may send: it is not masked.
      (second.socket as unknown as { _socket: { write(data: Buffer): void } })._socket.write(Buffer.from([0x82, 0x01, 0x00]));
      await gone;
      expect((await fetch(`http://${address}/health`)).status).toBe(200);
      small.rooms.get(room)!.run = () => {
        throw new Error('broken on purpose');
      };
      expect((await first.until('bye')).why).toBe('unknown_room');
      expect(small.rooms.size).toBe(0);
      expect(quiet).toHaveBeenCalled();
      expect((await fetch(`http://${address}/health`)).status).toBe(200);
      first.socket.close();
    } finally {
      quiet.mockRestore();
      address = usual;
      await small.stop();
    }
  });

  it('lets one address have only so many connections, if it is told where they come from', async () => {
    const from = (ip: string) => connect(page, { 'cf-connecting-ip': ip });
    const four = Array.from({ length: 4 }, (_, i) => from(`2001:db8:1:2::${i + 1}`));
    await Promise.all(four.map((c) => c.opened));
    const fifth = from('2001:db8:1:2:aaaa::9');
    expect((await fifth.until('bye')).why).toBe('busy');
    const other = from('203.0.113.7');
    await other.opened;
    other.hello();
    await other.until('welcome');
    // Whoever goes makes room.
    four[0]!.socket.close();
    await new Promise((r) => setTimeout(r, 100));
    const again = from('2001:db8:1:2::5');
    await again.opened;
    again.hello();
    await again.until('welcome');
    for (const c of [...four, fifth, other, again]) c.socket.close();
  });

  it('turns away other pages, other versions, nonsense and oversized messages', async () => {
    expect(await connect('https://elsewhere.example').opened).toBe(false);

    const old = connect();
    await old.opened;
    old.hello({ core: '0.0.1' });
    expect((await old.until('bye')).why).toBe('version');

    const lost = connect();
    await lost.opened;
    lost.hello({ room: 'ZZZZZ' });
    expect((await lost.until('bye')).why).toBe('unknown_room');

    const odd = connect();
    await odd.opened;
    odd.socket.send(Buffer.from([0xc1, 0xff, 0x00]));
    expect((await odd.until('bye')).why).toBe('bad');

    const big = connect();
    await big.opened;
    const closed = new Promise<number>((done) => big.socket.on('close', done));
    big.socket.send(Buffer.alloc(5000));
    expect(await closed).toBe(1009);
  });
});
