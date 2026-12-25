import { randomInt } from 'node:crypto';
import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { clientMessage, CORE_VERSION, HOUSE_BYTES, LIMITS, PROTOCOL, type ServerVersion } from 'furnicrazy-core/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { Accounts } from './accounts.ts';
import type { Config } from './config.ts';
import { Limiter } from './limiter.ts';
import { lineTo, type Line } from './line.ts';
import { PublishedNumbers } from './numbers.ts';
import { isAction, Room, type Brought } from './room.ts';
import { sourceOf, Sources, type Source } from './sources.ts';
import { Traffic } from './traffic.ts';
import { takeTurns } from './turns.ts';
import { unpack } from './unpack.ts';

/** Without characters that are easily mistaken for others. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** For how many seconds everything is waited for. */
export const WAITS = {
  /** Long enough to send somebody the link from a phone, which cuts off pages in the background. */
  emptyRoom: 600,
  /** From one question to the next whether somebody is still there. */
  heartbeat: 20,
  hello: 10,
  /** After this long without doing anything, whoever sits in a lobby makes room for others if there is none left. */
  idle: 600,
  /** Whoever has been told why the connection ends has this long to take it in. */
  farewell: 1,
};
/** So many connections above the limit still get an answer at the same time, namely that there are too many. */
const SPARE_CONNECTIONS = 20;
/** Checking a house keeps everything else waiting, so there are only so many in a short time, whoever brings them. */
const houseChecks = () => new Limiter(3, 10);
/** Everything that is said in a lobby. During a match there are inputs as well, which do not count here. */
const lobbyMessages = () => new Limiter(20, 0.5);
/** What Google states about somebody is about a kilobyte. */
const SIGN_IN_BYTES = 8192;
/** Whoever looks after the server asks how it is every few seconds, and starts it anew if there is no answer. */
const HEALTH_A_DAY = 50_000;

const seconds = () => performance.now() / 1000;

/** Somebody who is connected. */
interface Guest {
  line: Line;
  place: { room: Room; id: number } | null;
  /** When they last did something. */
  activeAt: number;
}

export function startServer(config: Config, accounts = new Accounts(config.accounts), waits = WAITS) {
  const rooms = new Map<string, Room>();
  const published = new PublishedNumbers(config.numbersAddress);
  void published.refresh();
  const checks = houseChecks();
  const traffic = new Traffic(config.maxDailyMegabytes);
  const sources = new Sources(config.maxPerAddress);
  const guests = new Set<Guest>();

  const http = createServer((request, response) => {
    if (!attempt('a request', () => respond(request, response))) request.destroy();
  });
  http.on('connection', (socket) => traffic.watch(socket));

  function respond(request: IncomingMessage, response: ServerResponse) {
    const origin = request.headers.origin ?? '';
    const allowed = config.origins.includes(origin);
    const answer = (status: number, body?: unknown) => {
      const text = body === undefined ? '' : JSON.stringify(body);
      response.writeHead(status, {
        ...(text !== '' && { 'content-type': 'application/json' }),
        ...(allowed && { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type, x-seat' }),
        ...(status !== 204 && { 'content-length': Buffer.byteLength(text) }),
        'cache-control': 'no-store',
        vary: 'origin',
      });
      response.end(text);
    };
    const source = sourceOf(request.headers);
    // Asked every few seconds, all day long, by anybody: it only says that the server is well.
    const isHealth = request.method === 'GET' && request.url === '/health';
    if (!sources.mayAsk(source, isHealth ? HEALTH_A_DAY : undefined)) return traffic.isOver() ? void request.destroy() : answer(429);
    if (isHealth) return answer(200, { status: 'ok' });
    // For the page, which may be newer than the server for a few minutes.
    if (request.method === 'GET' && request.url === '/version') {
      if (!allowed) return answer(404, {});
      return answer(200, { core: CORE_VERSION, protocol: PROTOCOL, ...(traffic.isOver() && { closed: 'used_up' }) } satisfies ServerVersion);
    }
    // For whoever has just published numbers and wants to know when they have arrived.
    if (request.method === 'GET' && request.url === '/numbers') {
      if (!allowed) return answer(404, {});
      published
        .refresh()
        .then(() => answer(200, { numbers: published.mark }))
        .catch(() => request.destroy());
      return;
    }
    if (request.url?.startsWith('/auth/')) {
      if (!allowed) return answer(404, {});
      if (request.method === 'OPTIONS') return answer(204);
      if (!accounts.isSetUp) return answer(503, {});
      if (request.method === 'POST' && request.url === '/auth/login') {
        signIn(request, accounts)
          .then(([status, body]) => answer(status, body))
          .catch(() => request.destroy());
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
    if (request.method === 'OPTIONS') return answer(204);
    const seat = request.headers['x-seat'];
    const room = rooms.get(code);
    if (request.method !== 'POST' || typeof seat !== 'string') return answer(404, {});
    // Houses may come from anybody, tuned numbers only from whoever may use the back office.
    if (what === 'numbers') {
      const pass = accounts.read(request.headers.authorization);
      if (!pass || !accounts.permits(pass.account)) return answer(401, { issues: [] });
    }
    // The same answer whether there is no such room or somebody else is its host.
    if (!room?.mayBring(seat)) return answer(404, { issues: [] });
    if (!room.takeUpload(what as Brought) || (what === 'house' && !checks.take())) return answer(429, { issues: ['too many files at once'] });
    readText(request, HOUSE_BYTES)
      .then((text) => {
        const issues = text === null ? [`the file is larger than ${HOUSE_BYTES / 1024} KiB`] : room.bring(what as Brought, seat, text);
        answer(issues === null ? 404 : issues.length > 0 ? 422 : 200, { issues: issues ?? [] });
      })
      .catch((error: unknown) => {
        console.error(`a file was not read: ${reasonOf(error)}`);
        request.destroy();
      });
  }

  const sockets = new WebSocketServer({ noServer: true, path: '/ws', maxPayload: LIMITS.messageBytes, perMessageDeflate: false });
  /** How many are being told that there is no room for them. */
  let turnedAway = 0;
  http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Before anything else: an error that nobody listens to would end the whole server.
    socket.on('error', () => socket.destroy());
    const isDone = attempt('a connection', () => {
      // By now the page can read why it cannot come in, without a connection.
      if (traffic.isOver()) return void socket.destroy();
      const source = sourceOf(request.headers);
      const refusal = !config.origins.includes(request.headers.origin ?? '')
        ? 403
        : !sources.mayAsk(source) || !sources.mayConnect(source)
          ? 429
          : turnedAway >= SPARE_CONNECTIONS
            ? 503
            : null;
      if (refusal === null) return sockets.handleUpgrade(request, socket, head, (ws) => letIn(ws, source));
      socket.once('finish', () => socket.destroy());
      socket.end(`HTTP/1.1 ${refusal} ${STATUS_CODES[refusal]}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    });
    if (!isDone) socket.destroy();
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

  /** Somebody else needs the place of whoever has sat in a lobby for longest without doing anything. False if there is nobody like that. */
  const makeRoom = () => {
    const idle = [...guests].filter((g) => seconds() - g.activeAt > waits.idle && g.place?.room.isIdleLobby);
    const longest = idle.toSorted((a, b) => a.activeAt - b.activeAt)[0];
    if (!longest) return false;
    guests.delete(longest);
    longest.line.close('idle');
    return true;
  };

  function letIn(socket: WebSocket, source: Source | null) {
    socket.on('error', () => socket.terminate());
    const line = lineTo(socket, traffic, waits.farewell);
    const hasPlace = sources.enter(source);
    if (!hasPlace || (guests.size >= config.maxConnections && !makeRoom())) {
      if (hasPlace) sources.leave(source);
      else console.warn('an address has all of its connections');
      turnedAway++;
      socket.on('close', () => turnedAway--);
      return line.close('busy');
    }
    const guest: Guest = { line, place: null, activeAt: seconds() };
    guests.add(guest);
    const flow = new Limiter(LIMITS.messagesPerSecond, 1 / LIMITS.messagesPerSecond);
    const lobby = lobbyMessages();
    const greeting = setTimeout(() => !guest.place && line.close('bad'), waits.hello * 1000);
    let hasAnswered = true;
    const heartbeat = setInterval(() => {
      if (!hasAnswered) return socket.terminate();
      hasAnswered = false;
      socket.ping();
    }, waits.heartbeat * 1000);
    // Only this shows that somebody takes in what is sent to them. Sending something themselves does not.
    socket.on('pong', () => (hasAnswered = true));
    socket.on('close', () => {
      clearTimeout(greeting);
      clearInterval(heartbeat);
      guests.delete(guest);
      sources.leave(source);
      attempt('the end of a connection', () => guest.place?.room.leave(guest.place.id, line, seconds()));
    });
    socket.on('message', (data) => {
      // Whoever has been told goodbye may still have messages on the way.
      if (socket.readyState !== socket.OPEN || !flow.take()) return;
      if (!attempt('a message', () => hear(guest, data as Buffer, source, lobby))) socket.terminate();
    });
  }

  function hear(guest: Guest, data: Buffer, source: Source | null, lobby: Limiter) {
    const { line, place } = guest;
    const parsed = clientMessage.safeParse(unpack(data));
    if (!parsed.success) return line.close('bad');
    const message = parsed.data;
    if (isAction(message)) guest.activeAt = seconds();
    if (place) {
      if (message.t !== 'in' && message.t !== 'leave' && !lobby.take()) return;
      return place.room.receive(place.id, line, message);
    }
    if (message.t !== 'hello') return line.close('bad');
    if (message.protocol !== PROTOCOL || message.core !== CORE_VERSION) return line.close('version');
    if (!message.room && !sources.mayOpenRoom(source)) return line.close('busy');
    // Whoever was away while the room got another code is known by the seat.
    const { seat } = message;
    const room = message.room ? (rooms.get(message.room) ?? [...rooms.values()].find((r) => seat && r.holds(seat))) : newRoom();
    if (!room) return line.close('unknown_room');
    const result = room.join(line, message.name, message.seat, seconds());
    if (typeof result === 'string') return line.close(result);
    guest.place = { room, id: result };
  }

  let countedAt = 0;
  const clock = setInterval(() => {
    const now = seconds();
    for (const [code, room] of rooms) {
      // A mistake in one room is the end of that room, not of everybody's.
      if (!attempt('a room', () => room.run(now))) {
        rooms.delete(code);
        attempt('closing a room', () => room.close('unknown_room'));
      } else if (room.emptySince !== null && now - room.emptySince > waits.emptyRoom) rooms.delete(code);
    }
    if (now - countedAt >= 1) {
      countedAt = now;
      traffic.update();
      if (traffic.isOver()) for (const { line } of guests) line.close('used_up');
    }
    if (traffic.isUsedUp()) for (const room of rooms.values()) room.turnDown({ id: 'used_up' });
    attempt('taking turns', () => takeTurns(rooms.values(), config.maxMatches, now));
  }, 1000 / 60);

  http.listen(config.port);
  return {
    http,
    rooms,
    async stop() {
      clearInterval(clock);
      for (const { line } of guests) line.close('restarting');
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
