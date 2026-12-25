import { randomBytes, randomInt } from 'node:crypto';
import { ContentError, TICKS_PER_SECOND, type SceneFile } from 'furnicrazy-core';
import { allowedValue, classic, modeFor, OWN, readTuning, readyFurniture, usualSettings, type Tuning } from 'furnicrazy-core/content';
import { checkedHouse, inShort } from './house.ts';
import { LIMITS, type ClientMessage, type Farewell, type News, type ServerMessage } from 'furnicrazy-core/protocol';
import { Limiter } from './limiter.ts';
import type { Line } from './line.ts';
import { Match, TICKS_PER_SNAPSHOT } from './match.ts';
import { PublishedNumbers } from './numbers.ts';
import { cleanText, uniqueName } from './text.ts';

interface Player {
  id: number;
  slot: number;
  name: string;
  seat: string;
  kind: string;
  ready: boolean;
  line: Line | null;
  awaySince: number;
  /** Has left on purpose, so there is nobody to wait for. */
  gone: boolean;
  chat: Limiter;
  /** Coming back means being told about the whole house again. */
  returns: Limiter;
}

/** Played by the server. It stays in its slot from match to match until the host takes it away. */
interface ComputerSeat {
  id: number;
  slot: number;
  /** Its number. */
  name: string;
}

/** What the host may bring along as a file. */
export type Brought = 'house' | 'numbers';
/** Longest name of a file that was brought. */
const TITLE_LENGTH = 40;
/**
 * For how long a lost connection may come back, and other waits. The lobby waits longest: phones cut off pages in the
 * background, and somebody has to send the link around. Without anybody who goes on, the results give way to the lobby.
 */
const SECONDS = { awayInLobby: 120, awayInMatch: 60, awayAtStart: 20, results: 60, afterLastHit: 3, betweenTurnNews: 1, betweenNews: 10 };
/** After a pause no more than this is caught up with. */
const MOST_BEHIND = 0.25;
/**
 * How long the processor may work on a match in a house that somebody has brought, in milliseconds: at once, and in every
 * second. There are such houses that take many times as much work as those of the game. Their matches then go slower, and
 * everybody else's do not notice. A full match in a large house of the game takes about 10 to 25.
 */
const WORK = { atOnce: 300, perSecond: 60 };

function anyKind() {
  const kinds = readyFurniture();
  return kinds[randomInt(kinds.length)]!;
}

/** Whether somebody does something. A page that is merely open sends inputs as well, but they are empty. */
export const isAction = (m: ClientMessage) => m.t !== 'in' || m.mx !== 0 || m.my !== 0 || m.press !== undefined || m.use === true;

/** `patience`: for how many seconds a lost connection may come back. */
const hasLeft = (p: Player, now: number, patience: number) => p.gone || (!p.line && now - p.awaySince > patience);

export class Room {
  /** Where the room can be found. */
  code: string;
  private phase: 'lobby' | 'match' | 'results' = 'lobby';
  private players: Player[] = [];
  private computers: ComputerSeat[] = [];
  private nextId = 1;
  private settings = usualSettings();
  private match: Match | null = null;
  private lastHouse: string | undefined;
  private ownHouse: SceneFile | null = null;
  private ownNumbers: Tuning | null = null;
  private readonly published: PublishedNumbers;
  /** Finds another code for the room, under which it can be found from then on. */
  private readonly move: () => string;
  private endsAt = 0;
  private clock = 0;
  private behind = 0;
  /** Whose say it was when the match began. Told instead of who has it now, which would show who is away. */
  private hostAtStart = 0;
  /** How the last match ended, for whoever comes back while the results are shown, and since when they are. */
  private results: ServerMessage | null = null;
  private resultsSince = 0;
  /** When somebody last did something; a page that is merely open does not count. */
  private activeAt = performance.now() / 1000;
  /** Checking a house takes far longer than checking numbers. */
  private readonly uploads: Record<Brought, Limiter> = { house: new Limiter(5, 2), numbers: new Limiter(12, 0.5) };
  /** When the last player left, or null while somebody is here. */
  emptySince: number | null = 0;
  /** Since when it has been waiting for its turn to play, or null if it does not want to. */
  waitsSince: number | null = null;
  private turnToldAt = 0;
  /** When everybody was last told anything. */
  private toldAt = 0;
  /** How often everybody is told how the room is: every change at once, unless there are many in a short time. */
  private readonly lists = new Limiter(20, 0.5);
  /** Something has changed since everybody was told. */
  private isOutdated = false;
  /** What the match may still take of the processor, in milliseconds. */
  private work = new Limiter(WORK.atOnce, 1 / WORK.perSecond);
  /** Whether the match has had to go slower. */
  private isSlow = false;

  constructor(code: string, published = new PublishedNumbers(''), move = () => code) {
    this.code = code;
    this.published = published;
    this.move = move;
  }

  /** Whether somebody of this room has that seat, who may know it by an earlier code. */
  holds = (seat: string) => this.players.some((p) => p.seat === seat && !p.gone);

  /** Gives the client a place, or a reason why not. */
  join(line: Line, name: string, seat: string | undefined, now: number): number | Farewell {
    this.clock ||= now;
    // Whoever has left on purpose is not let back in to look on.
    const known = seat ? this.players.find((p) => p.seat === seat && !p.gone) : undefined;
    if (known) {
      if (!known.returns.take()) return 'busy';
      known.line?.close('replaced');
      known.line = line;
      this.match?.resend(known.id);
    } else {
      if (this.phase === 'match') return 'started';
      if (this.freeSlots.length === 0) return 'full';
    }
    const player: Player = known ?? {
      id: this.nextId++,
      slot: this.freeSlots[0]!,
      name: uniqueName(
        name,
        this.players.map((p) => p.name),
        LIMITS.nameLength,
      ),
      seat: randomBytes(16).toString('hex'),
      kind: anyKind(),
      ready: false,
      line,
      awaySince: now,
      gone: false,
      chat: new Limiter(LIMITS.chatBurst, LIMITS.chatSecondsPerMessage),
      returns: new Limiter(12, 5),
    };
    if (!known) this.players.push(player);
    this.emptySince = null;
    this.activeAt = now;
    line.send({ t: 'welcome', room: this.code, seat: player.seat, you: player.id });
    if (this.match) line.send(this.startMessage());
    if (this.phase === 'results' && this.results) line.send(this.results);
    // Whoever comes is told in any case. During a match nobody else is to notice that somebody was away.
    if (this.phase === 'match' || !this.tellRoom()) this.describeTo([player]);
    return player.id;
  }

  leave(id: number, line: Line, now: number) {
    const player = this.players.find((p) => p.id === id);
    if (!player || player.line !== line) return;
    // Whoever has the say next has not asked to start.
    if (player === this.host) this.waitsSince = null;
    player.line = null;
    player.awaySince = now;
    // Furniture that does nothing would give itself away if the others were told whose it is.
    if (this.phase === 'match') return;
    player.ready = false;
    this.tellRoom();
  }

  receive(id: number, line: Line, message: ClientMessage) {
    const player = this.players.find((p) => p.id === id);
    // A connection that was replaced may still have messages on the way.
    if (!player || player.line !== line) return;
    if (isAction(message)) this.activeAt = this.clock || this.activeAt;
    const isHost = this.host === player;
    switch (message.t) {
      case 'in':
        this.match?.input(id, message);
        return;
      case 'chat':
        return this.chat(player, message.text);
      case 'pick':
        if (this.phase === 'match' || !readyFurniture().includes(message.kind)) return;
        player.kind = message.kind;
        return this.describeTo([player]);
      case 'ready':
        if (this.phase !== 'lobby' || player.ready === message.on) return;
        player.ready = message.on;
        this.tellRoom();
        return;
      case 'setting': {
        const brought: Record<string, unknown> = { house: this.ownHouse, numbers: this.ownNumbers };
        const value = message.value === OWN && brought[message.id] ? OWN : allowedValue(message.id, message.value);
        if (!isHost || this.phase !== 'lobby' || value === null || value === this.settings[message.id]) return;
        this.settings[message.id] = value;
        this.tellRoom();
        return;
      }
      case 'slot':
        if (isHost && this.phase === 'lobby') this.setSlot(message.at, message.computer);
        return;
      case 'remove':
        if (isHost && this.phase === 'lobby' && message.player !== id) this.remove(message.player);
        return;
      case 'start':
        if (!isHost || !this.canStart || this.waitsSince !== null) return;
        this.waitsSince = this.clock;
        this.turnToldAt = 0;
        return;
      case 'stay':
        if (!isHost || this.waitsSince === null) return;
        this.waitsSince = null;
        this.tellRoom();
        return;
      case 'lobby':
        if (isHost && this.phase === 'results') this.backToLobby();
        return;
      case 'leave':
        // From now on this is nobody any more: nothing is sent, and nothing that was asked for still counts.
        player.gone = true;
        return this.leave(id, line, this.clock);
      case 'hello':
        return;
    }
  }

  /**
   * The host does not want somebody here. As they still have the link, the room gets another code; everybody else is told
   * and stays. Whoever has been invited but is not here yet needs the new link.
   */
  private remove(id: number) {
    const player = this.players.find((p) => p.id === id && !p.gone);
    if (!player) return;
    const { line } = player;
    player.gone = true;
    player.line = null;
    this.players = this.players.filter((p) => p !== player);
    line?.close('removed');
    this.code = this.move();
    for (const p of this.players) p.line?.send({ t: 'welcome', room: this.code, seat: p.seat, you: p.id });
    this.tell({ t: 'news', news: { id: 'removed', name: player.name, room: this.code } });
    this.tellRoom();
  }

  /** Whether this is the host, in the lobby. */
  mayBring = (seat: string) => this.phase === 'lobby' && this.host?.seat === seat;
  /** False if there were too many files in a short time. */
  takeUpload = (what: Brought) => this.uploads[what].take();
  /** For how many seconds nobody has done anything. */
  idleFor = (now: number) => now - this.activeAt;
  /** Whether everybody is out and somebody still looks on while the computers play to the end. */
  get isWatched() {
    return this.phase === 'match' && this.players.some((p) => p.line) && !this.players.some((p) => this.match!.isAlive(p.id));
  }

  /** Takes a file from the host: a house or tuned numbers. Returns what is wrong with it; an empty list means it is in use now. */
  bring(what: Brought, seat: string, text: string): string[] | null {
    if (!this.mayBring(seat)) return null;
    this.activeAt = this.clock || this.activeAt;
    if (what === 'house') {
      const { house, issues } = checkedHouse(text);
      if (!house) return issues;
      this.ownHouse = { ...house, name: cleanText(house.name, TITLE_LENGTH) || house.id };
    } else {
      const { tuning, issues } = readTuning(text);
      if (!tuning) return inShort(issues);
      this.ownNumbers = { ...tuning, name: cleanText(tuning.name, TITLE_LENGTH) || what };
    }
    this.settings[what] = OWN;
    this.tellRoom();
    return [];
  }

  private get host() {
    return this.players.find((p) => p.line) ?? this.players[0];
  }

  get canStart() {
    const here = this.players.filter((p) => p.line);
    const enough = here.length > 0 && here.length + this.computers.length >= classic.players[0];
    return this.phase === 'lobby' && enough && here.every((p) => p.ready || p === this.host);
  }

  private get everybody() {
    return [...this.players, ...this.computers];
  }
  private get freeSlots() {
    const taken = new Set(this.everybody.map((p) => p.slot));
    return Array.from({ length: classic.players[1] }, (_, slot) => slot).filter((slot) => !taken.has(slot));
  }
  private setSlot(slot: number, wantsComputer: boolean) {
    const others = this.computers.filter((c) => c.slot !== slot);
    if (!wantsComputer) {
      if (others.length === this.computers.length) return;
      this.computers = others;
    } else {
      if (!this.freeSlots.includes(slot)) return;
      const names = new Set(this.computers.map((c) => c.name));
      let number = 1;
      while (names.has(String(number))) number++;
      this.computers.push({ id: this.nextId++, slot, name: String(number) });
    }
    this.tellRoom();
  }

  get isPlaying() {
    return this.phase === 'match';
  }
  /** Whether everybody only waits for each other here, and not for their turn to play. */
  get isIdleLobby() {
    return this.phase !== 'match' && this.waitsSince === null;
  }
  /** Until the match is over at the latest, with the results. */
  get secondsLeft() {
    if (this.endsAt) return this.endsAt - this.clock;
    const { world, rules } = this.match!;
    return (rules.mode.seconds ?? Infinity) - world.tick / world.hz + SECONDS.afterLastHit;
  }
  /** How long a match with the present settings takes at most. */
  get longestMatch() {
    return (modeFor(this.settings).seconds ?? Infinity) + SECONDS.afterLastHit;
  }
  /** Ends the match as if its time were up. */
  endMatch() {
    if (this.match) this.match.world.over = true;
  }
  /** Tells a room that wants to play why it cannot at the moment. */
  turnDown(why: News) {
    if (this.waitsSince === null) return;
    this.waitsSince = null;
    this.tell({ t: 'news', news: why });
    this.tellRoom();
  }
  tellTurn(ahead: number, seconds: number | null, now: number) {
    if (now - this.turnToldAt < SECONDS.betweenTurnNews) return;
    // The first time, the room itself does not know yet that it has to wait.
    if (this.turnToldAt === 0) this.tellRoom();
    this.turnToldAt = now;
    this.tell({ t: 'queue', ahead, seconds });
  }

  private tell(message: ServerMessage) {
    this.toldAt = this.clock;
    for (const p of this.players) p.line?.send(message);
  }

  /**
   * Tells everybody how the room is now. After many changes in a short time that has to wait a little, and is then told once
   * for all of them; false in that case.
   */
  private tellRoom(): boolean {
    this.isOutdated = !this.lists.take(this.clock * 1000);
    if (!this.isOutdated) this.describeTo(this.players);
    return !this.isOutdated;
  }
  /** What is chosen is told only to the one who chose it. */
  private describeTo(to: Player[]) {
    const during = this.phase === 'match';
    const people = this.players.map((p) => ({
      id: p.id,
      slot: p.slot,
      computer: false,
      name: p.name,
      ready: during || p.ready,
      host: during ? p.id === this.hostAtStart : p === this.host,
      here: during || p.line !== null,
    }));
    const computers = this.computers.map((c) => ({ ...c, computer: true, ready: true, host: false, here: true }));
    const players = [...people, ...computers].toSorted((a, b) => a.slot - b.slot);
    const { phase, settings } = this;
    const brought = { ownHouse: this.ownHouse?.name ?? null, ownNumbers: this.ownNumbers?.name ?? null };
    const waiting = this.waitsSince !== null;
    if (to === this.players) this.toldAt = this.clock;
    for (const p of to) p.line?.send({ t: 'room', phase, players, settings, pick: p.kind, ...brought, waiting });
  }

  private startMessage(): ServerMessage {
    const { scene, numbers, rules } = this.match!;
    return {
      t: 'start',
      scene,
      numbers,
      mode: rules.mode.id,
      seconds: rules.mode.seconds,
      hz: TICKS_PER_SECOND,
      ticksPerSnapshot: TICKS_PER_SNAPSHOT,
      left: this.match!.left,
    };
  }

  /** Begins to play. False if that was not possible: then everybody stays in the lobby and is told why. */
  start(now: number): boolean {
    this.waitsSince = null;
    // Whoever has just lost the connection comes along, and has as long to come back as during the match.
    const coming = this.players.filter((p) => !hasLeft(p, now, SECONDS.awayAtStart));
    let match: Match;
    try {
      match = new Match(
        [...coming.map(({ id, kind }) => ({ id, kind })), ...this.computers.map(({ id }) => ({ id, kind: anyKind(), computer: true }))],
        this.settings,
        { ownHouse: this.ownHouse, numbers: this.settings.numbers === OWN && this.ownNumbers ? this.ownNumbers.numbers : this.published.current },
        this.lastHouse,
      );
    } catch (error) {
      const isFull = error instanceof ContentError;
      console.warn(`a match did not begin: ${error instanceof Error ? error.message : 'unknown reason'}`);
      this.tell({ t: 'news', news: { id: isFull ? 'no_floor' : 'not_begun' } });
      this.tellRoom();
      return false;
    }
    this.match = match;
    this.players = coming;
    this.activeAt = now;
    this.lastHouse = match.scene.id;
    this.hostAtStart = this.host?.id ?? 0;
    this.phase = 'match';
    this.endsAt = 0;
    this.behind = 0;
    this.work = new Limiter(WORK.atOnce, 1 / WORK.perSecond);
    this.isSlow = false;
    this.tell(this.startMessage());
    this.tellRoom();
    return true;
  }

  private backToLobby() {
    this.phase = 'lobby';
    this.match = null;
    this.results = null;
    for (const p of this.players) p.ready = false;
    this.tellRoom();
  }

  private chat(player: Player, raw: string) {
    const text = cleanText(raw, LIMITS.chatLength);
    if (!text || !player.chat.take()) return;
    const dead = this.phase === 'match' && !this.match!.isAlive(player.id);
    for (const p of this.players) {
      // The living hear nothing from those who are out, who can see the whole house.
      if (dead && this.match!.isAlive(p.id)) continue;
      p.line?.send({ t: 'chat', from: player.name, text, dead });
    }
  }

  /** Called often; catches up with the time that has passed. `now` is in seconds. */
  run(now: number) {
    const passed = Math.min(MOST_BEHIND, now - (this.clock || now));
    this.clock = now;
    if (this.isOutdated) this.tellRoom();
    this.emptySince = this.players.some((p) => p.line && !p.gone) ? null : (this.emptySince ?? now);
    if (this.phase === 'match') {
      this.behind = Math.min(MOST_BEHIND, this.behind + passed);
      // Houses of the game never take too much, so nothing has to be measured there.
      const isOwn = this.match!.scene === this.ownHouse;
      while (this.behind >= 1 / TICKS_PER_SECOND && this.phase === 'match' && !(isOwn && this.isOverworked(now))) {
        this.behind -= 1 / TICKS_PER_SECOND;
        const before = isOwn ? process.threadCpuUsage() : null;
        this.tick(now);
        if (!before) continue;
        const { user, system } = process.threadCpuUsage(before);
        this.work.charge((user + system) / 1000, now * 1000);
      }
    } else {
      // However long a room waits, it starts with the newest numbers.
      if (this.phase === 'lobby') void this.published.refresh();
      // The results are over before anybody has been away for too long.
      const patience = this.phase === 'results' ? Infinity : SECONDS.awayInLobby;
      const staying = this.players.filter((p) => !hasLeft(p, now, patience));
      const isShorter = staying.length < this.players.length;
      this.players = staying;
      if (this.phase === 'results' && (staying.length === 0 || now - this.resultsSince > SECONDS.results)) this.backToLobby();
      else if (isShorter) this.tellRoom();
      // A page has to notice when nothing reaches it any more.
      else if (now - this.toldAt > SECONDS.betweenNews) this.tell({ t: 'here' });
    }
  }

  /** Whether the match has had more than its share of the processor for now. Everybody in it is told the first time. */
  private isOverworked(now: number): boolean {
    if (this.work.left(now * 1000) > 0) return false;
    if (!this.isSlow) this.tell({ t: 'news', news: { id: 'too_slow' } });
    return (this.isSlow = true);
  }

  private tick(now: number) {
    const match = this.match!;
    const gone = this.players.filter((p) => hasLeft(p, now, SECONDS.awayInMatch));
    for (const p of gone) match.remove(p.id);
    match.tick();
    // Computers play on to the end for whoever is out and looks on, but not when nobody is there any more.
    if (gone.length === this.players.length) match.world.over = true;
    if (match.world.tick % TICKS_PER_SNAPSHOT === 0 || match.world.over) {
      for (const p of this.players) if (p.line?.isClear()) p.line.send(match.snapshot(p.id));
    }
    for (const { player, by } of match.newlyOut()) {
      for (const p of this.players) p.line?.send({ t: 'out', player, left: match.left, yours: by.includes(p.id) });
    }
    if (!match.world.over) return;
    this.endsAt ||= now + SECONDS.afterLastHit;
    if (now < this.endsAt) return;
    this.phase = 'results';
    this.resultsSince = now;
    const who = (id: number) => ({ name: this.everybody.find((p) => p.id === id)?.name ?? '', computer: this.computers.some((c) => c.id === id) });
    this.results = { t: 'over', places: match.places().map((p) => ({ ...p, ...who(p.player) })) };
    this.tell(this.results);
    this.match = null;
    this.tellRoom();
  }

  close(why: Farewell) {
    for (const p of this.players) p.line?.close(why);
  }
}
