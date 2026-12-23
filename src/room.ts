import { randomBytes, randomInt } from 'node:crypto';
import { TICKS_PER_SECOND, type SceneFile } from 'furnicrazy-core';
import { allowedValue, classic, OWN_HOUSE, readyFurniture, usualSettings } from 'furnicrazy-core/content';
import { checkedHouse } from './house.ts';
import { LIMITS, type ClientMessage, type Farewell, type ServerMessage } from 'furnicrazy-core/protocol';
import { Limiter } from './limiter.ts';
import { Match, TICKS_PER_SNAPSHOT } from './match.ts';
import { cleanText, uniqueName } from './text.ts';

/** The way to one client. */
export interface Line {
  send(message: ServerMessage): void;
  /** False while earlier messages are still on their way; snapshots are skipped meanwhile. */
  isClear(): boolean;
  close(why: Farewell): void;
}
interface Player {
  id: number;
  name: string;
  seat: string;
  kind: string;
  ready: boolean;
  line: Line | null;
  awaySince: number;
  chat: Limiter;
}

const SECONDS = { awayInLobby: 20, awayInMatch: 60, afterLastHit: 3 };

export class Room {
  readonly code: string;
  private phase: 'lobby' | 'match' | 'results' = 'lobby';
  private players: Player[] = [];
  private nextId = 1;
  private settings = usualSettings();
  private match: Match | null = null;
  private ownHouse: SceneFile | null = null;
  private endsAt = 0;
  private clock = 0;
  private behind = 0;
  /** When the last player left, or null while somebody is here. */
  emptySince: number | null = 0;

  constructor(code: string) {
    this.code = code;
  }

  /** Gives the client a place, or a reason why not. */
  join(line: Line, name: string, seat: string | undefined, now: number): number | Farewell {
    const known = seat ? this.players.find((p) => p.seat === seat) : undefined;
    if (known) {
      known.line?.close('replaced');
      known.line = line;
      this.match?.resend(known.id);
    } else {
      if (this.phase !== 'lobby') return 'started';
      if (this.players.length >= classic.players[1]) return 'full';
    }
    const kinds = readyFurniture();
    const player: Player = known ?? {
      id: this.nextId++,
      name: uniqueName(
        name,
        this.players.map((p) => p.name),
        LIMITS.nameLength,
      ),
      seat: randomBytes(16).toString('hex'),
      kind: kinds[randomInt(kinds.length)]!,
      ready: false,
      line,
      awaySince: now,
      chat: new Limiter(LIMITS.chatBurst, LIMITS.chatSecondsPerMessage),
    };
    if (!known) this.players.push(player);
    this.emptySince = null;
    line.send({ t: 'welcome', room: this.code, seat: player.seat, you: player.id });
    if (this.match) line.send(this.startMessage());
    this.tellRoom();
    return player.id;
  }

  leave(id: number, line: Line, now: number) {
    const player = this.players.find((p) => p.id === id);
    if (!player || player.line !== line) return;
    player.line = null;
    player.awaySince = now;
    player.ready = false;
    if (this.players.every((p) => !p.line)) this.emptySince = now;
    this.tellRoom();
  }

  receive(id: number, message: ClientMessage) {
    const player = this.players.find((p) => p.id === id);
    if (!player) return;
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
        return this.tellRoom();
      case 'ready':
        if (this.phase !== 'lobby') return;
        player.ready = message.on;
        return this.tellRoom();
      case 'setting': {
        const own = message.id === 'house' && message.value === OWN_HOUSE && this.ownHouse !== null;
        const value = own ? OWN_HOUSE : allowedValue(message.id, message.value);
        if (!isHost || this.phase !== 'lobby' || value === null) return;
        this.settings[message.id] = value;
        return this.tellRoom();
      }
      case 'start':
        if (isHost && this.canStart) this.start();
        return;
      case 'lobby':
        if (isHost && this.phase === 'results') this.backToLobby();
        return;
      case 'hello':
        return;
    }
  }

  /** Takes a house file from the host. Returns what is wrong with it; an empty list means it is in use now. */
  bringHouse(seat: string, text: string): string[] | null {
    if (this.phase !== 'lobby' || this.host?.seat !== seat) return null;
    const result = checkedHouse(text);
    if (!result.house) return result.issues;
    this.ownHouse = result.house;
    this.settings.house = OWN_HOUSE;
    this.tellRoom();
    return [];
  }

  private get host() {
    return this.players.find((p) => p.line) ?? this.players[0];
  }

  private get canStart() {
    const here = this.players.filter((p) => p.line);
    return this.phase === 'lobby' && here.length >= classic.players[0] && here.every((p) => p.ready || p === this.host);
  }

  private tell(message: ServerMessage) {
    for (const p of this.players) p.line?.send(message);
  }

  /** What is chosen is told only to the one who chose it. */
  private tellRoom() {
    const players = this.players.map((p) => ({ id: p.id, name: p.name, ready: p.ready, host: p === this.host, here: p.line !== null }));
    // During a match nobody learns who has lost the connection: furniture that does nothing would give itself away.
    if (this.phase === 'match') for (const p of players) p.here = true;
    for (const p of this.players)
      p.line?.send({ t: 'room', phase: this.phase, players, settings: this.settings, pick: p.kind, ownHouse: this.ownHouse?.name ?? null });
  }

  private startMessage(): ServerMessage {
    return { t: 'start', scene: this.match!.scene, mode: this.match!.rules.mode.id, hz: TICKS_PER_SECOND, ticksPerSnapshot: TICKS_PER_SNAPSHOT };
  }

  private start() {
    this.players = this.players.filter((p) => p.line);
    this.match = new Match(
      this.players.map(({ id, kind }) => ({ id, kind })),
      this.settings,
      this.ownHouse,
      randomInt(2 ** 31),
    );
    this.phase = 'match';
    this.endsAt = 0;
    this.behind = 0;
    this.tell(this.startMessage());
    this.tellRoom();
  }

  private backToLobby() {
    this.phase = 'lobby';
    this.match = null;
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
    const passed = Math.min(0.25, now - (this.clock || now));
    this.clock = now;
    if (this.phase === 'match') {
      this.behind += passed;
      while (this.behind >= 1 / TICKS_PER_SECOND && this.phase === 'match') {
        this.behind -= 1 / TICKS_PER_SECOND;
        this.tick(now);
      }
    } else {
      const staying = this.players.filter((p) => p.line || now - p.awaySince < SECONDS.awayInLobby);
      if (staying.length < this.players.length) {
        this.players = staying;
        this.tellRoom();
      }
    }
  }

  private tick(now: number) {
    const match = this.match!;
    for (const p of this.players) if (!p.line && now - p.awaySince > SECONDS.awayInMatch) match.remove(p.id);
    match.tick();
    if (match.world.tick % TICKS_PER_SNAPSHOT === 0 || match.world.winners) {
      for (const p of this.players) if (p.line?.isClear()) p.line.send(match.snapshot(p.id));
    }
    for (const player of match.newlyOut()) this.tell({ t: 'out', player, left: match.left });
    if (!match.world.winners) return;
    this.endsAt ||= now + SECONDS.afterLastHit;
    if (now < this.endsAt) return;
    this.phase = 'results';
    const nameOf = (id: number) => this.players.find((p) => p.id === id)?.name ?? '';
    this.tell({ t: 'over', places: match.places().map((p) => ({ ...p, name: nameOf(p.player) })) });
    this.match = null;
    this.tellRoom();
  }

  close(why: Farewell) {
    for (const p of this.players) p.line?.close(why);
  }
}
