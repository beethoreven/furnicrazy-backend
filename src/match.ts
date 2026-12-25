import { randomBytes, randomInt } from 'node:crypto';
import {
  Computer,
  createMatch,
  compileScene,
  facingToStep,
  sceneSchema,
  standings,
  step,
  takeOut,
  toCentimetre,
  viewOf,
  wholeView,
  type Body,
  type Debris,
  type Intent,
  type RandomState,
  type Rules,
  type World,
  type SceneFile,
} from 'furnicrazy-core';
import { houseFor, makeRules, modeFor, objectRules, OWN, readyFurniture, type Numbers, type SettingValue } from 'furnicrazy-core/content';
import { Slimmer, type ClientMessage, type Place, type SlimSnapshot, type Snapshot, type WireDebris } from 'furnicrazy-core/protocol';
import { Projector } from './projector.ts';

export const TICKS_PER_SNAPSHOT = 2;
/** Inputs that may wait. More would only add delay, and never more than one is used per tick. */
const MOST_WAITING = 6;
/** For how many ticks a missing input is taken to be the same as the last one. */
const BRIDGED_TICKS = 3;

/** How long is watched before saying that inputs wait needlessly. */
const SPARE_WINDOW_SECONDS = 0.5;

type Input = Extract<ClientMessage, { t: 'in' }>;
interface Seat {
  player: number;
  kind: string;
  body: number;
  waiting: Input[];
  last: Intent;
  missing: number;
  /** The fewest inputs that were left waiting in this window and in the one before; -1 if one was missing. */
  fewest: [now: number, before: number];
  ack: number;
  projector: Projector;
  slimmer: Slimmer;
  /** Plays instead of somebody at a keyboard. */
  computer: Computer | null;
}

const wireDebris = ({ kind, x, y, z, ux, uy }: Debris): WireDebris => ({
  kind,
  x: toCentimetre(x),
  y: toCentimetre(y),
  z: toCentimetre(z),
  facing: facingToStep(ux, uy),
});

/** A player's own furniture as it may be told to that player: without ids of others. */
function ownBody(body: Body): Body {
  const actor = body.actor!;
  return { ...body, id: 0, actor: { ...actor, action: actor.action && { ...actor.action, hits: {} } } };
}

/** Chance that nobody can work out from what it has led to. Drawn anew for whatever asks. */
function unguessable(): RandomState {
  const bytes = randomBytes(16);
  return [0, 4, 8, 12].map((at) => bytes.readInt32LE(at)) as RandomState;
}

/** One match, from the first tick to the last. Knows players only by number. */
export class Match {
  readonly scene: SceneFile;
  readonly rules: Rules;
  /** Clients need them to run the same rules. */
  readonly numbers: Numbers;
  readonly world: World;
  private readonly seats = new Map<number, Seat>();
  /** How everything looks in one tick, for all who see it. */
  private texts = { tick: -1, of: new Map<number, string>() };

  constructor(
    players: { id: number; kind: string; computer?: boolean }[],
    settings: Record<string, SettingValue>,
    { ownHouse, numbers }: { ownHouse: SceneFile | null; numbers: Numbers },
    /** The house of the match before this one. */
    before?: string,
  ) {
    this.scene = settings.house === OWN && ownHouse ? ownHouse : houseFor(String(settings.house), randomInt(2 ** 31), players.length, before);
    this.numbers = numbers;
    this.rules = makeRules(modeFor(settings), numbers);
    const scene = compileScene(sceneSchema.parse(this.scene), objectRules);
    const { world, seats } = createMatch(
      scene,
      this.rules,
      players.map((p) => p.kind),
      readyFurniture(),
      unguessable,
    );
    this.world = world;
    if (players.some((p) => p.computer)) Computer.prepare(world);
    players.forEach((p, i) => {
      this.seats.set(p.id, {
        player: p.id,
        kind: p.kind,
        body: seats[i]!,
        waiting: [],
        last: { mx: 0, my: 0 },
        missing: 0,
        fewest: [0, 0],
        ack: 0,
        projector: new Projector(),
        slimmer: new Slimmer(),
        computer: p.computer ? new Computer(unguessable) : null,
      });
    });
  }

  input(player: number, message: Input) {
    const seat = this.seats.get(player);
    if (!seat || message.seq <= (seat.waiting.at(-1)?.seq ?? seat.ack)) return;
    seat.waiting.push(message);
    if (seat.waiting.length > MOST_WAITING) seat.waiting.shift();
  }

  tick() {
    const intents = new Map<number, Intent>();
    const windowEnds = this.world.tick % Math.round(this.world.hz * SPARE_WINDOW_SECONDS) === 0;
    for (const seat of this.seats.values()) {
      if (seat.computer) {
        const body = this.bodyOf(seat.player);
        if (body) intents.set(seat.body, seat.computer.next(this.world, this.rules, body));
        continue;
      }
      if (windowEnds) seat.fewest = [Number.POSITIVE_INFINITY, seat.fewest[0]];
      intents.set(seat.body, this.nextIntent(seat));
      seat.fewest[0] = Math.min(seat.fewest[0], seat.missing > 0 ? -1 : seat.waiting.length);
    }
    step(this.world, this.rules, intents);
  }

  private nextIntent(seat: Seat): Intent {
    const next = seat.waiting.shift();
    if (next) {
      const { mx, my, press, use } = next;
      seat.ack = next.seq;
      seat.missing = 0;
      seat.last = { mx, my, use };
      return { ...seat.last, press };
    }
    return ++seat.missing <= BRIDGED_TICKS ? seat.last : { mx: 0, my: 0 };
  }

  private bodyOf(player: number) {
    const id = this.seats.get(player)?.body;
    return this.world.bodies.find((b) => b.id === id);
  }

  private repairOf(player: number) {
    const id = this.seats.get(player)?.body;
    return this.world.repairs.find((r) => r.body.id === id);
  }

  /** Not out for good. */
  isAlive = (player: number) => this.bodyOf(player) !== undefined || this.repairOf(player) !== undefined;

  /** Everything `player` may know now. Whoever is out sees the whole house, but still not which furniture is a player. */
  snapshot(player: number): SlimSnapshot {
    const seat = this.seats.get(player)!;
    const { world, rules } = this;
    const body = this.bodyOf(player);
    const repair = this.repairOf(player);
    // Whoever comes back sees no more than before, or breaking would be a way to look around.
    const eyes = body ?? repair?.body;
    const view = eyes && viewOf(world, rules, eyes);
    const { bodies, thrown } = view ?? wholeView(world);
    if (this.texts.tick !== world.tick) this.texts = { tick: world.tick, of: new Map() };
    const { on, off } = seat.projector.update([...bodies, ...thrown], world.tick, world.hz, this.texts.of);
    const snapshot: Snapshot = {
      t: 'snap',
      tick: world.tick,
      ack: seat.ack,
      spare: body ? Math.min(...seat.fewest) : 0,
      me: eyes ? ownBody(eyes) : null,
      back: repair ? Math.max(0, repair.back - world.tick) / world.hz : null,
      broke: world.broke[seat.body] ?? 0,
      on,
      off,
      debris: (view ? view.debris : world.debris).map(wireDebris),
      movers: (view ? view.movers : world.movers).map(({ id, open, opening }) => [id, open, opening]),
    };
    return seat.slimmer.slim(snapshot);
  }

  /** The next snapshot tells `player` everything again. */
  resend(player: number) {
    const seat = this.seats.get(player);
    if (!seat) return;
    seat.projector.forget();
    seat.slimmer.forget();
    seat.waiting = [];
    seat.ack = 0;
    seat.fewest = [0, 0];
  }

  /** Takes a player out who is not coming back. */
  remove(player: number) {
    const seat = this.seats.get(player);
    if (seat) takeOut(this.world, seat.body);
  }

  /** Players whose furniture broke in the last tick, and those it counts for. */
  newlyOut(): { player: number; by: number[] }[] {
    return this.world.events.flatMap((e) => (e.type === 'eliminated' ? [{ player: this.playerOf(e.body), by: e.by.map(this.playerOf) }] : []));
  }

  private playerOf = (body: number) => [...this.seats.values()].find((s) => s.body === body)!.player;

  get left() {
    return this.world.bodies.filter((b) => b.actor).length + this.world.repairs.length;
  }

  /** How everybody has done, best first. */
  places(): Omit<Place, 'name' | 'computer'>[] {
    return standings(this.world, this.rules).map(({ body, ...how }) => ({ ...how, player: this.playerOf(body) }));
  }
}
