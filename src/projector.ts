import { randomInt } from 'node:crypto';
import type { SeenBody } from 'furnicrazy-core';
import type { WireBody } from 'furnicrazy-core/protocol';

/** A body that comes back into sight within this time keeps its id, so that nothing flickers at an edge. */
const GRACE_SECONDS = 0.2;

interface Known {
  id: number;
  sent: string;
  lostAt: number | null;
}

/**
 * What one viewer has been told so far. Ids are random, belong to this viewer alone and end when a body leaves sight:
 * nobody can follow a piece of furniture through a wall, or compare notes with another player.
 */
export class Projector {
  private readonly known = new Map<number, Known>();
  private readonly used = new Set<number>();

  /**
   * The difference between what is in sight now and what was sent before. Depends on nothing else. A thing looks the same
   * to everybody in the same tick, so its `texts` can be shared among viewers.
   */
  update(bodies: SeenBody[], tick: number, hz: number, texts = new Map<number, string>()): { on: WireBody[]; off: number[] } {
    const on: WireBody[] = [];
    const off: number[] = [];
    const seen = new Set<number>();
    for (const { key, ...looks } of bodies) {
      seen.add(key);
      let entry = this.known.get(key);
      if (!entry) this.known.set(key, (entry = { id: this.freshId(), sent: '', lostAt: null }));
      entry.lostAt = null;
      const text = texts.get(key) ?? JSON.stringify(looks);
      texts.set(key, text);
      if (text === entry.sent) continue;
      entry.sent = text;
      on.push({ id: entry.id, ...looks });
    }
    for (const [key, entry] of this.known) {
      if (seen.has(key)) continue;
      entry.lostAt ??= tick;
      if (tick - entry.lostAt < GRACE_SECONDS * hz) continue;
      this.known.delete(key);
      this.used.delete(entry.id);
      off.push(entry.id);
    }
    return { on: on.sort((a, b) => a.id - b.id), off: off.sort((a, b) => a - b) };
  }

  /** After a reconnect the client knows nothing, so everything has to be sent again. */
  forget() {
    this.known.clear();
    this.used.clear();
  }

  private freshId() {
    let id: number;
    do id = randomInt(1, 65536);
    while (this.used.has(id));
    this.used.add(id);
    return id;
  }
}
