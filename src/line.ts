import { Packr } from 'msgpackr';
import type { Farewell, ServerMessage } from 'furnicrazy-core/protocol';
import type { WebSocket } from 'ws';
import type { Traffic } from './traffic.ts';

/** The way to one client. */
export interface Line {
  send(message: ServerMessage): void;
  /** False while earlier messages are still on their way; snapshots are skipped meanwhile. */
  isClear(): boolean;
  close(why: Farewell): void;
}

/** Above this many bytes on their way, snapshots wait. */
const CROWDED_BYTES = 32_768;
/** Somebody for whom this much waits takes nothing in any more. The largest message, a match in a house of one's own, has about a tenth. */
const MOST_WAITING_BYTES = 1_000_000;
/** Most messages are so small that the headers of the packet that each of them needs count as well. An estimate. */
const PACKET_BYTES = 40;

const packr = new Packr({ useRecords: false });

type Socket = Pick<WebSocket, 'readyState' | 'OPEN' | 'bufferedAmount' | 'send' | 'close' | 'terminate'>;
/** `patience`: for how many seconds somebody who has been told goodbye may still hold on to the connection. */
export function lineTo(socket: Socket, traffic: Traffic, patience: number): Line {
  const send = (message: ServerMessage) => {
    if (socket.readyState !== socket.OPEN) return;
    // What waits takes up memory, however long the other side leaves it there.
    if (socket.bufferedAmount > MOST_WAITING_BYTES) return socket.terminate();
    traffic.add(PACKET_BYTES);
    socket.send(packr.pack(message));
  };
  return {
    send,
    isClear: () => socket.bufferedAmount < CROWDED_BYTES,
    close(why) {
      if (socket.readyState !== socket.OPEN) return;
      send({ t: 'bye', why });
      socket.close();
      setTimeout(() => socket.terminate(), patience * 1000).unref();
    },
  };
}
