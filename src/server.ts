import { randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { Packr } from 'msgpackr';
import { clientMessage, CORE_VERSION, LIMITS, PROTOCOL, type Farewell, type ServerMessage } from 'furnicrazy-core/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Config } from './config.ts';
import { Limiter } from './limiter.ts';
import { Room, type Line } from './room.ts';

/** Without characters that are easily mistaken for others. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const EMPTY_ROOM_SECONDS = 60;
const HEARTBEAT_SECONDS = 20;
const HELLO_SECONDS = 10;
/** Above this many bytes on their way, snapshots wait. */
const CROWDED_BYTES = 32_768;

const packr = new Packr({ useRecords: false });
const seconds = () => performance.now() / 1000;

export function startServer(config: Config) {
  const rooms = new Map<string, Room>();
  const http = createServer((request, response) => {
    const known = request.method === 'GET' && request.url === '/health';
    response.writeHead(known ? 200 : 404, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    response.end(known ? JSON.stringify({ ok: true, protocol: PROTOCOL, core: CORE_VERSION }) : '{}');
  });
  const sockets = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: LIMITS.messageBytes,
    perMessageDeflate: false,
    verifyClient: ({ origin }: { origin?: string }) => config.origins.includes(origin ?? '') && sockets.clients.size < config.maxConnections,
  });

  const newRoom = () => {
    if (rooms.size >= config.maxRooms) return null;
    let code: string;
    do code = Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (rooms.has(code));
    const room = new Room(code);
    rooms.set(code, room);
    return room;
  };

  sockets.on('connection', (socket) => {
    const line = lineTo(socket);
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
    socket.on('error', () => socket.terminate());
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
      if (place) return place.room.receive(place.id, message);
      if (message.t !== 'hello') return line.close('bad');
      if (message.protocol !== PROTOCOL || message.core !== CORE_VERSION) return line.close('version');
      const room = message.room ? rooms.get(message.room) : newRoom();
      if (!room) return line.close(message.room ? 'unknown_room' : 'busy');
      const result = room.join(line, message.name, message.seat, seconds());
      if (typeof result === 'string') return line.close(result);
      place = { room, id: result };
    });
  });

  const clock = setInterval(() => {
    const now = seconds();
    for (const [code, room] of rooms) {
      room.run(now);
      if (room.emptySince !== null && now - room.emptySince > EMPTY_ROOM_SECONDS) rooms.delete(code);
    }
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

function unpack(data: Buffer): unknown {
  try {
    return packr.unpack(data);
  } catch {
    return undefined;
  }
}

function lineTo(socket: WebSocket): Line {
  const send = (message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(packr.pack(message));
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
