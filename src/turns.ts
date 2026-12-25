import type { Room } from './room.ts';

/** A match in which nobody has done anything for this long ends when others wait. */
const IDLE_SECONDS = 300;
/** After so long without a key, a match without a limit ends in any case. Computers among themselves are done sooner. */
const FORGOTTEN_SECONDS = 2400;

/** Lets rooms that want to play begin in the order in which they asked, with at most `most` matches at once, and tells the others how long it takes. */
export function takeTurns(rooms: Iterable<Room>, most: number, now: number) {
  const all = [...rooms];
  const playing = all.filter((r) => r.isPlaying);
  const waiting = all.filter((r) => r.waitsSince !== null && r.emptySince === null).toSorted((a, b) => a.waitsSince! - b.waitsSince!);
  for (const room of playing) if (room.idleFor(now) > FORGOTTEN_SECONDS) room.endMatch();
  if (waiting.length === 0) return;
  // A room that is not ready when its turn comes keeps its place, but does not hold up the others.
  for (const room of waiting.filter((r) => r.canStart).slice(0, Math.max(0, most - playing.length))) {
    if (room.start(now)) playing.push(room);
  }
  const still = waiting.filter((r) => r.waitsSince !== null);
  if (still.length > 0) playing.find((r) => r.idleFor(now) > IDLE_SECONDS && !r.isWatched)?.endMatch();
  // When each place becomes free, at the latest.
  const free = Array.from({ length: Math.max(most, playing.length) }, (_, i) => playing[i]?.secondsLeft ?? 0);
  still.forEach((room, ahead) => {
    const begins = Math.min(...free);
    room.tellTurn(ahead, Number.isFinite(begins) ? Math.ceil(begins) : null, now);
    free[free.indexOf(begins)] = begins + room.longestMatch;
  });
}
