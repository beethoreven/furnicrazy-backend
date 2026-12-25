import { randomInt } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { Packr } from 'msgpackr';
import { clientMessage, CORE_VERSION, HOUSE_BYTES, LIMITS, PROTOCOL, type Farewell, type ServerMessage } from 'furnicrazy-core/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { Accounts } from './accounts.ts';
import type { Config } from './config.ts';
import { Limiter } from './limiter.ts';
import { PublishedNumbers } from './numbers.ts';
import { Room, type Brought, type Line } from './room.ts';
import { Traffic } from './traffic.ts';
import { takeTurns } from './turns.ts';

/** Without characters that are easily mistaken for others. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Long enough to send somebody the link from a phone, which cuts off pages in the background. */
const EMPTY_ROOM_SECONDS = 600;
const HEARTBEAT_SECONDS = 20;
const HELLO_SECONDS = 10;
/** So many connections above the limit still get an answer, namely that there are too many. */
const SPARE_CONNECTIONS = 20;
/** Checking a house keeps everything else waiting, so there are only so many in a short time, whoever brings them. */
const houseChecks = () => new Limiter(3, 2);
/** What Google states about somebody is about a kilobyte. */
const SIGN_IN_BYTES = 8192;
/** Above this many bytes on their way, snapshots wait. */
const CROWDED_BYTES = 32_768;

const packr = new Packr({ useRecords: false });
const seconds = () => performance.now() / 1000;

export function startServer(config: Config, accounts = new Accounts(config.accounts)) {
  const rooms = new Map<string, Room>();
  const published = new PublishedNumbers(config.numbersAddress);
  void published.refresh();
  const checks = houseChecks();
  const traffic = new Traffic(config.maxDailyMegabytes);
  const http = createServer((request, response) => {
    const origin = request.headers.origin ?? '';
    const allowed = config.origins.includes(origin);
    const answer = (status: number, body: unknown) => {
      response.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'access-control-allow-origin': allowed ? origin : 'null',
        'access-control-allow-headers': 'authorization, content-type, x-seat',
        vary: 'origin',
      });
      response.end(JSON.stringify(body));
    };
    // Asked every few seconds, all day long, by anybody: it only says that the server is well.
    if (request.method === 'GET' && request.url === '/health') return answer(200, { status: 'ok' });
    // For the page, which may be newer than the server for a few minutes.
    if (request.method === 'GET' && request.url === '/version') return allowed ? answer(200, { core: CORE_VERSION, protocol: PROTOCOL }) : answer(404, {});
    // For whoever has just published numbers and wants to know when they have arrived.
    if (request.method === 'GET' && request.url === '/numbers') {
      if (!allowed) return answer(404, {});
      void published.refresh().then(() => answer(200, { numbers: published.mark }));
      return;
    }
    if (request.url?.startsWith('/auth/')) {
      if (!allowed) return answer(404, {});
      if (request.method === 'OPTIONS') return answer(204, {});
      if (!accounts.isSetUp) return answer(503, {});
      if (request.method === 'POST' && request.url === '/auth/login') {
        void signIn(request, accounts).then(([status, body]) => answer(status, body), () => request.destroy()); // prettier-ignore
        return;
      }
      if (request.method !== 'GET' || request.url !== '/auth/status') return answer(404, {});
      const pass = accounts.read(request.headers.authorization);
      if (!pass) return answer(401, {});
      // A pass that is sound but no longer permitted is an answer, not a failure.
      const authorized = accounts.permits(pass.account);
      const renewed = authorized && pass.isOld ? { session_token: accounts.issue(pass.account) } : {};
      return answer(200, { authorized, is_admin: authorized, email: pass.account.email, ...renewed });
    }
    const [, code, what] = /^\/rooms\/([A-Z0-9]{5})\/(house|numbers)$/.exec(request.url ?? '') ?? [];
    if (!code || !allowed) return answer(404, {});
    if (request.method === 'OPTIONS') return answer(204, {});
    const seat = request.headers['x-seat'];
    const room = rooms.get(code);
    if (request.method !== 'POST' || typeof seat !== 'string' || !room) return answer(404, {});
    // Houses may come from anybody, tuned numbers only from whoever may use the back office.
    if (what === 'numbers') {
      const pass = accounts.read(request.headers.authorization);
      if (!pass || !accounts.permits(pass.account)) return answer(401, { issues: [] });
    }
    if (!room.mayBring(seat)) return answer(403, { issues: [] });
    if (!room.takeUpload(what as Brought) || (what === 'house' && !checks.take())) return answer(429, { issues: ['too many files at once'] });
    readText(request, HOUSE_BYTES)
      .then((text) => {
        const issues = text === null ? [`the file is larger than ${HOUSE_BYTES / 1024} KiB`] : room.bring(what as Brought, seat, text);
        answer(issues === null ? 403 : issues.length > 0 ? 422 : 200, { issues: issues ?? [] });
      })
      .catch((error: unknown) => {
        console.error(`a file was not read: ${reasonOf(error)}`);
        request.destroy();
      });
  });
  const sockets = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: LIMITS.messageBytes,
    perMessageDeflate: false,
    verifyClient: ({ origin }: { origin?: string }) =>
      config.origins.includes(origin ?? '') && sockets.clients.size < config.maxConnections + SPARE_CONNECTIONS,
  });

  const freshCode = () => {
    let code: string;
    do code = Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (rooms.has(code));
    return code;
  };
  const newRoom = () => {
    // Nobody is in more than one room, so there are always empty ones among so many.
    if (rooms.size >= config.maxConnections * 2) {
      const empty = [...rooms.values()].filter((r) => r.emptySince !== null).toSorted((a, b) => a.emptySince! - b.emptySince!);
      rooms.delete(empty[0]?.code ?? '');
    }
    const room: Room = new Room(freshCode(), published, () => {
      const code = freshCode();
      rooms.delete(room.code);
      rooms.set(code, room);
      return code;
    });
    rooms.set(room.code, room);
    return room;
  };

  const perAddress = new Map<string, number>();
  sockets.on('connection', (socket, request: IncomingMessage) => {
    // Before anything else: an error that nobody listens to would end the whole server.
    socket.on('error', () => socket.terminate());
    const line = lineTo(socket, traffic);
    if (sockets.clients.size > config.maxConnections) return line.close('busy');
    const address = addressOf(request);
    if (address) {
      const others = perAddress.get(address) ?? 0;
      if (others >= config.maxPerAddress) {
        console.warn(`an address has all of its connections; ${perAddress.size} addresses are connected`);
        return line.close('busy');
      }
      perAddress.set(address, others + 1);
      socket.on('close', () => {
        const left = perAddress.get(address)! - 1;
        if (left > 0) perAddress.set(address, left);
        else perAddress.delete(address);
      });
    }
    const flow = new Limiter(LIMITS.messagesPerSecond, 1 / LIMITS.messagesPerSecond);
    let place: { room: Room; id: number } | null = null;
    let heard = true;
    const greeting = setTimeout(() => !place && line.close('bad'), HELLO_SECONDS * 1000);
    const heartbeat = setInterval(() => {
      if (!heard) return socket.terminate();
      heard = false;
      socket.ping();
    }, HEARTBEAT_SECONDS * 1000);
    socket.on('pong', () => (heard = true));
    socket.on('close', () => {
      clearTimeout(greeting);
      clearInterval(heartbeat);
      place?.room.leave(place.id, line, seconds());
    });
    socket.on('message', (data) => {
      heard = true;
      if (!flow.take()) return;
      const parsed = clientMessage.safeParse(unpack(data as Buffer));
      if (!parsed.success) return line.close('bad');
      const message = parsed.data;
      if (place) return place.room.receive(place.id, line, message);
      if (message.t !== 'hello') return line.close('bad');
      if (message.protocol !== PROTOCOL || message.core !== CORE_VERSION) return line.close('version');
      // Whoever was away while the room got another code is known by the seat.
      const { seat } = message;
      const room = message.room ? (rooms.get(message.room) ?? [...rooms.values()].find((r) => seat && r.holds(seat))) : newRoom();
      if (!room) return line.close('unknown_room');
      const result = room.join(line, message.name, message.seat, seconds());
      if (typeof result === 'string') return line.close(result);
      place = { room, id: result };
    });
  });

  const clock = setInterval(() => {
    const now = seconds();
    for (const [code, room] of rooms) {
      // A mistake in one room is the end of that room, not of everybody's.
      if (!attempt('a room', () => room.run(now))) {
        rooms.delete(code);
        attempt('closing a room', () => room.close('unknown_room'));
      } else if (room.emptySince !== null && now - room.emptySince > EMPTY_ROOM_SECONDS) rooms.delete(code);
    }
    if (traffic.isUsedUp()) for (const room of rooms.values()) room.turnDown('今天玩的人太多，伺服器的流量用完了。明天早上八點以後再來。');
    attempt('taking turns', () => takeTurns(rooms.values(), config.maxMatches, now));
  }, 1000 / 60);

  http.listen(config.port);
  return {
    http,
    rooms,
    async stop() {
      clearInterval(clock);
      for (const room of rooms.values()) room.close('restarting');
      sockets.close();
      await new Promise((done) => http.close(done));
    },
  };
}

const reasonOf = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : 'unknown reason');
let lastFailure = '';
/** Goes on whatever happens. The same mistake over and over is written down once. */
function attempt(what: string, work: () => void): boolean {
  try {
    work();
    return true;
  } catch (error) {
    const failure = `${what} failed: ${error instanceof Error ? error.stack : reasonOf(error)}`;
    if (failure !== lastFailure) console.error((lastFailure = failure));
    return false;
  }
}

/**
 * Where a connection comes from, or null if that is not known, as in local use. The service in front of this server writes
 * this field itself; `x-forwarded-for` also contains whatever the other side has written into it. A household shares the
 * first half of an IPv6 address.
 */
function addressOf({ headers }: IncomingMessage): string | null {
  const address = headers['cf-connecting-ip'];
  if (typeof address !== 'string' || address === '') return null;
  return address.includes(':') ? address.split('::')[0]!.split(':').slice(0, 4).join(':') : address;
}

/** Takes what Google states about somebody, once, and gives a pass of our own for it. */
async function signIn(request: IncomingMessage, accounts: Accounts): Promise<[status: number, body: unknown]> {
  const text = await readText(request, SIGN_IN_BYTES);
  let idToken: unknown;
  try {
    idToken = (JSON.parse(text ?? '') as { id_token?: unknown } | null)?.id_token;
  } catch {
    // Not what the page sends.
  }
  const account = typeof idToken === 'string' ? await accounts.verify(idToken) : null;
  if (!account) return [401, {}];
  if (!accounts.permits(account)) return [403, { authorized: false, email: account.email }];
  return [200, { session_token: accounts.issue(account), email: account.email, is_admin: true }];
}

/** The body of a request, or null if it is too long. */
async function readText(request: IncomingMessage, most: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    // The rest is still taken in, so that the answer can be read.
    if (size <= most) parts.push(part);
    else if (size > most * 4) throw new Error('far too long');
  }
  return size > most ? null : Buffer.concat(parts).toString('utf8');
}

function unpack(data: Buffer): unknown {
  try {
    return packr.unpack(data);
  } catch {
    return undefined;
  }
}

function lineTo(socket: WebSocket, traffic: Traffic): Line {
  const send = (message: ServerMessage) => {
    if (socket.readyState !== socket.OPEN) return;
    const data = packr.pack(message);
    traffic.add(data.length);
    socket.send(data);
  };
  return {
    send,
    isClear: () => socket.bufferedAmount < CROWDED_BYTES,
    close(why: Farewell) {
      send({ t: 'bye', why });
      socket.close();
    },
  };
}
