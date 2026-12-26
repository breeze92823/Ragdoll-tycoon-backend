// One shared battlefield: five bases, one per player, bots on the rest. The server runs the
// game's own simulation (src/game, copied from the frontend) and streams it 20 times a second.
// Players move themselves (bounded here); everything else is decided on this side.
import { Room, ServerError, type Client } from "colyseus";
import { AVATAR_MAX_LEN, NAME_MAX, PRIVATE_EMPTY_MS, REPORT_EVERY_MS, ROOM_MAX_CLIENTS, SAVE_EVERY_MS, SNAPSHOT_EVERY, VIDEO_ITEM } from "../constants.js";
import { claimGuestSave, getPlayers, type PlayerDoc } from "../db.js";
import { knobs, report, startPlatform, verifyAd, verifyToken, type Identity, type Report } from "../bloxity.js";
import { newTicket, park, take, track } from "../resume.js";
import { AI, ECONOMY, SIM, WORLD } from "../game/config.js";
import { Sim } from "../game/sim/sim.js";
import { assignClone, buyClone, evolve, nearBoard, trainClone, trainingCode } from "../game/sim/base.js";
import { dayOf, loadDaily } from "../game/sim/daily.js";
import { BOT_NAMES, MpDirector } from "../game/sim/mpdirector.js";
import { copyEvent, encodeSnapshot } from "../game/sim/protocol.js";
import { switches, switchesRev } from "../game/sim/switches.js";
import { GAME_VERSION, VERSION_REFUSED, refuseVersion } from "../game/sim/version.js";
import { startSwitches } from "../switches.js";

interface Session {
  seat: number;
  account: string; // who they are signed in as, "" = guest
  userId: string; // where progress is stored, "" = nowhere (a guest, or a save that could not be read)
  auth: number; // sign-ins so far: a slow answer to an old one is dropped
  resume: string; // ticket that gets the progress back after a lost connection
  name: string;
  chatId: string; // what Bloxity chat calls this player
  avatar: string; // Bloxity look JSON, relayed for the others to draw
  walk: string;
  playtime: number;
  videoProgress: number;
  settings: Record<string, number | string | boolean>;
  joinedAt: number;
  ready: boolean;
  lastAttack: number;
  revives: number;
  busy: boolean; // an ad token is being verified
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: unknown, max: number) => (finite(v) ? Math.min(max, Math.max(-max, v)) : 0);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
// The game's own settings menu; anything else a client sends is dropped.
const settings = (v: any) => {
  const out: Session["settings"] = {};
  for (const [key, min, max] of [["music", 0, 1], ["sfx", 0, 1], ["sensitivity", 0.3, 2.5]] as const) if (finite(v?.[key])) out[key] = Math.min(max, Math.max(min, v[key]));
  if (["auto", "low", "medium", "high"].includes(v?.quality)) out.quality = v.quality;
  if (typeof v?.reducedShake === "boolean") out.reducedShake = v.reducedShake;
  return out;
};
type Progress = Partial<PlayerDoc>;
const look = (v: unknown) => (typeof v === "string" && v.length <= AVATAR_MAX_LEN ? v : "");

export class BattleRoom extends Room {
  // Pages from before the version check (no number) are refused only in production; see version.js.
  static strictVersion = process.env.NODE_ENV === "production";
  maxClients = ROOM_MAX_CLIENTS;
  sim: any;
  mp: any;
  sessions = new Map<string, Session>();
  private pending: unknown[] = [];
  private acc = 0;
  private steps = 0;
  private isPrivate = false;
  private emptyTimer: { clear(): void } | null = null;
  private switchesRev = switchesRev();

  messages = {
    // Sent once the client is listening: it gets the current state of the room.
    ready: (client: Client) => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.ready) return;
      this.welcome(client, s);
      client.send("roster", this.roster());
      this.sendTeams();
    },
    // Signed in, out or to another account: same connection, room and seat, other save.
    auth: async (client: Client, m: any): Promise<void> => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.ready) return;
      const n = ++s.auth;
      const current = () => this.sessions.get(client.sessionId) === s && s.auth === n;
      const who = await this.identify(m);
      if (!current()) return;
      const id = who?.id ?? "";
      if (s.account && s.account !== id) {
        // One account's progress never carries to the next.
        const stats = this.reports(s);
        await this.save(s);
        if (!current()) return;
        void report(stats);
        Object.assign(s, { account: "", userId: "", chatId: "", name: this.nameOf(null, m), playtime: 0, videoProgress: 0, joinedAt: Date.now() });
        this.seat(s, null);
      }
      if (who && s.account !== id) {
        const { doc, stored } = await this.load(who);
        if (!current()) return;
        this.kickOthers(s, id);
        Object.assign(s, { account: id, userId: stored ? id : "", chatId: who.dev ? "" : id, name: this.nameOf(who, m) });
        if (doc) Object.assign(s, { playtime: doc.playtime ?? 0, joinedAt: Date.now(), settings: { ...settings(doc.settings), ...settings(m?.settings) } });
        // An account without progress keeps what was just played here as a guest.
        if (doc?.tutorialDone) {
          s.videoProgress = doc.videoProgress ?? 0;
          this.seat(s, doc);
        } else {
          this.sim.teams[s.seat].name = s.name;
          const seat = this.mp.seats[s.seat];
          seat.member = !!s.userId;
          // Restarted today: what was already collected stays collected.
          if (doc?.daily) seat.daily = loadDaily(doc.daily, dayOf(this.mp.now()), this.sim.rng);
        }
        void this.save(s);
      }
      s.avatar = look(m?.avatar);
      s.walk = text(m?.walk, 40);
      this.track(s);
      client.send("auth", { ok: !!who || !m?.token });
      this.welcome(client, s);
      this.sendRoster();
      this.sendTeams();
    },
    // [uid, x, y, z, yaw, vx, vz, vy, grounded]
    p: (client: Client, m: any) => {
      const h = this.hero(client);
      if (!h || !h.remote || !Array.isArray(m) || m[0] !== (h.uid & 0xffff)) return;
      const r = WORLD.radius;
      h.report = { x: clamp(m[1], r), y: Math.max(0, clamp(m[2], 8)), z: clamp(m[3], r), yaw: clamp(m[4], 100), vx: clamp(m[5], 30), vz: clamp(m[6], 30), vy: clamp(m[7], 30), grounded: !!m[8] };
      h.sprinting = Math.hypot(h.report.vx, h.report.vz) > 9;
    },
    atk: (client: Client, m: any) => {
      const h = this.hero(client);
      const s = this.sessions.get(client.sessionId);
      if (!h || !h.remote || !s || this.sim.time - s.lastAttack < 0.12) return;
      s.lastAttack = this.sim.time;
      h.intent.useFace = !!m?.useFace;
      h.intent.faceYaw = clamp(m?.yaw, 100);
      h.intent.mx = clamp(m?.mx, 1);
      h.intent.mz = clamp(m?.mz, 1);
      h.intent.attack = true;
    },
    kick: (client: Client) => {
      const h = this.hero(client);
      if (h?.remote) h.intent.kick = true;
    },
    rev: (client: Client, id: unknown) => {
      const h = this.hero(client);
      if (h?.remote) h.intent.reviveId = Number.isInteger(id) && (id as number) >= 0 && (id as number) < SIM.maxFighters ? (id as number) : -1;
    },
    gate: (client: Client) => {
      const h = this.hero(client);
      if (h) this.sim.useGate(h);
    },
    // Base purchases. The rules (cash, level, ownership, slot) live in game/sim/base.js.
    evolve: (client: Client) => {
      const h = this.hero(client);
      if (h && nearBoard(h, 9)) this.answer(client, "evolved", evolve(this.sim, h.team));
    },
    buy: (client: Client, type: unknown) => {
      const h = this.hero(client);
      if (h) this.answer(client, "bought", buyClone(this.sim, h.team, type as string));
    },
    train: (client: Client, type: unknown) => {
      const h = this.hero(client);
      if (h) this.answer(client, "trained", trainClone(this.sim, h.team, type as string));
    },
    assign: (client: Client, m: any) => {
      const h = this.hero(client);
      if (h) this.answer(client, "assigned", assignClone(this.sim, h.team, m?.slot, m?.type));
    },
    // The daily chest, stored at once.
    chest: (client: Client) => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.ready || this.mp.openChest(s.seat)) return;
      this.sendTeams(client);
      void this.save(s);
    },
    home: (client: Client) => {
      const h = this.hero(client);
      if (!h) return;
      h.report = null;
      this.sim.sendHome(h);
    },
    away: (client: Client, on: unknown) => {
      const s = this.sessions.get(client.sessionId);
      if (s?.ready) this.mp.away(s.seat, !!on);
    },
    settings: (client: Client, m: unknown) => {
      const s = this.sessions.get(client.sessionId);
      if (s) Object.assign(s.settings, settings(m));
    },
    // "Restart game": the progress is wiped here and the page reloads once it is stored.
    reset: async (client: Client): Promise<void> => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.ready) return;
      this.seat(s, { daily: this.mp.serialize(s.seat).daily }); // today's chest and quests are not handed out twice
      s.videoProgress = 0;
      await this.save(s);
      client.send("reset");
    },
    avatar: (client: Client, m: any) => {
      const s = this.sessions.get(client.sessionId);
      if (!s) return;
      s.avatar = look(m?.avatar);
      s.walk = text(m?.walk, 40);
      this.sendRoster();
    },
    emote: (client: Client, id: unknown) => {
      const s = this.sessions.get(client.sessionId);
      if (s?.ready) this.broadcast("emote", { seat: s.seat, id: text(id, 40) }, { except: client });
    },
    // A rewarded video is playing over a dead hero: hold the respawn (a minute at most).
    hold: (client: Client, on: unknown) => {
      const h = this.hero(client);
      if (h) h.hold = on ? this.sim.time + 60 : 0;
    },
    revive: async (client: Client, m: any): Promise<void> => {
      const s = this.sessions.get(client.sessionId);
      const h = this.hero(client);
      if (!s || !h || s.busy || s.revives >= 10) return;
      s.busy = true;
      const uid = h.uid;
      const ok = await verifyAd(m?.token, "revive");
      s.busy = false;
      if (this.sessions.get(client.sessionId) !== s) return;
      h.hold = 0;
      // The same death only: a respawn meanwhile means there is nothing left to revive.
      if (!ok || h.uid !== uid || !this.mp.isDead(s.seat)) return;
      s.revives++;
      this.sim.reviveAt(h, h.x, h.z);
    },
    item: async (client: Client, m: any): Promise<void> => {
      const s = this.sessions.get(client.sessionId);
      if (!s?.ready || s.busy || m?.id !== VIDEO_ITEM.id) return;
      s.busy = true;
      const ok = await verifyAd(m?.token, `item-${VIDEO_ITEM.id}`);
      s.busy = false;
      if (!ok || this.sessions.get(client.sessionId) !== s) return;
      if (++s.videoProgress >= VIDEO_ITEM.videos) {
        s.videoProgress = 0;
        this.sim.teams[s.seat].cash += VIDEO_ITEM.cash;
      }
      client.send("item", { id: VIDEO_ITEM.id, progress: s.videoProgress, videos: VIDEO_ITEM.videos, granted: s.videoProgress === 0 });
      void this.save(s);
    },
  };

  // A page from another build is turned away before it takes a seat, so its stored save is untouched;
  // it reloads and joins as the new build.
  onAuth(_client: Client, options: any) {
    if (refuseVersion(options?.v, BattleRoom.strictVersion)) throw new ServerError(VERSION_REFUSED, `update:${GAME_VERSION}`);
    return true;
  }

  onCreate(options?: { private?: boolean }) {
    startPlatform();
    startSwitches();
    this.sim = new Sim({ seed: (Math.random() * 1e9) | 0 });
    this.mp = new MpDirector(this.sim);
    this.sim.eventCount = 0;
    this.isPrivate = !!options?.private;
    if (this.isPrivate) {
      void this.setPrivate(true);
      this.autoDispose = false;
      this.emptyTimer = this.clock.setTimeout(() => { void this.disconnect(); }, PRIVATE_EMPTY_MS);
    }
    this.setSimulationInterval((ms) => this.advance(ms), 1000 / 60);
    this.clock.setInterval(() => this.sessions.forEach((s) => void this.save(s)), SAVE_EVERY_MS);
    this.clock.setInterval(() => { void report(this.reports()); }, REPORT_EVERY_MS);
  }

  // Puts a player's progress on their seat.
  private seat(s: Session, save: Progress | null) {
    this.mp.join(s.seat, save, s.name);
    this.mp.seats[s.seat].member = !!s.userId;
  }

  private hero(client: Client) {
    const s = this.sessions.get(client.sessionId);
    return s?.ready ? this.sim.fighters[this.sim.teams[s.seat].hero] : null;
  }

  // Tells a player how their purchase went, with the new cash and clones at once.
  private answer(client: Client, done: string, refused: string) {
    client.send("base", refused ? { refused } : { done });
    if (!refused) this.sendTeams(client);
  }

  private advance(ms: number) {
    const { sim } = this;
    this.acc = Math.min(this.acc + ms / 1000, SIM.step * 8);
    sim.cashMult = knobs.cashMultiplier;
    AI.brawlers = knobs.brawlers;
    if (this.switchesRev !== switchesRev()) {
      this.switchesRev = switchesRev();
      this.broadcast("switches", switches);
    }
    while (this.acc >= SIM.step) {
      this.acc -= SIM.step;
      sim.step(SIM.step);
      for (let i = 0; i < sim.eventCount; i++) if (sim.events[i].type !== "objective") this.pending.push(copyEvent(sim.events[i]));
      sim.eventCount = 0;
      for (const [team, e] of sim.privs) this.clientOfSeat(team)?.send("priv", e);
      sim.privs.length = 0;
      this.steps++;
      if (this.steps % SNAPSHOT_EVERY === 0) {
        this.broadcastBytes("s", encodeSnapshot(sim, this.pending), {});
        this.pending.length = 0;
      }
      if (this.steps % 15 === 0) this.sendTeams();
    }
  }

  private clientOfSeat(seat: number) {
    return this.clients.find((c) => this.sessions.get(c.sessionId)?.seat === seat);
  }

  private sendTeams(only?: Client) {
    const teams = this.sim.teams.map((t: any) => [t.cash, t.kills]);
    const training = this.sim.teams.map(trainingCode);
    for (const c of only ? [only] : this.clients) {
      const s = this.sessions.get(c.sessionId);
      if (!s?.ready) continue;
      const me = this.mp.seats[s.seat];
      c.send("teams", { teams, training, me: { stage: me.stage, goal: me.goal, goalKills: me.goalKills, owned: this.sim.teams[s.seat].owned, daily: this.mp.dailyView(s.seat) } });
    }
  }

  private roster() {
    const out = this.sim.teams.map((t: any, seat: number) => ({ seat, name: BOT_NAMES[seat], human: false, id: "", avatar: "", walk: "" }));
    for (const s of this.sessions.values()) if (s.ready) out[s.seat] = { seat: s.seat, name: s.name, human: true, id: s.chatId, avatar: s.avatar, walk: s.walk };
    return out;
  }
  private sendRoster() {
    this.broadcast("roster", this.roster());
  }

  private welcome(client: Client, s: Session) {
    client.send("welcome", { seat: s.seat, videoProgress: s.videoProgress, settings: s.settings, resume: s.resume, version: GAME_VERSION, switches });
  }

  // Who this is according to Bloxity; null = a guest. Outside production a local test id stands in
  // for a sign-in, so saves can be tried.
  private async identify(options: any): Promise<(Identity & { dev?: boolean }) | null> {
    const who = await verifyToken(options?.token);
    if (who) return who;
    const dev = process.env.NODE_ENV !== "production" ? text(options?.devId, 64) : "";
    return dev ? { id: dev, name: "", carriedFrom: [], dev: true } : null;
  }

  private nameOf(who: Identity | null, options: any) {
    return (who?.name || text(options?.name, NAME_MAX)).replace(/[<>&"'`]/g, "").slice(0, NAME_MAX) || "Guest";
  }

  // An account's save. On its first sign-in, progress made as a Bloxity guest comes along, once.
  // stored = false: it could not be read, so it must not be overwritten either.
  private async load(who: Identity): Promise<{ doc: PlayerDoc | null; stored: boolean; claimed: boolean }> {
    const players = getPlayers();
    if (!players) return { doc: null, stored: true, claimed: false };
    try {
      const doc = await players.findOne({ _id: who.id });
      if (doc || !who.carriedFrom.length) return { doc, stored: true, claimed: false };
      const guest = await claimGuestSave(players, who.carriedFrom[0], who.id);
      return { doc: guest, stored: true, claimed: !!guest };
    } catch (err) {
      console.warn("[room] load failed", err);
      return { doc: null, stored: false, claimed: false };
    }
  }

  // One account, one seat.
  private kickOthers(s: Session, account: string) {
    for (const [sid, o] of this.sessions) if (o !== s && o.account === account) this.clients.find((c) => c.sessionId === sid)?.leave(4000);
  }

  private progress(s: Session): Progress {
    const { v, ...progress } = this.mp.serialize(s.seat);
    return { ...progress, videoProgress: s.videoProgress, playtime: Math.floor(this.playtime(s)) };
  }
  private track(s: Session) {
    track(s.resume, s, s.account, () => this.progress(s));
  }

  async onJoin(client: Client, options?: any) {
    this.emptyTimer?.clear();
    const taken = new Set([...this.sessions.values()].map((s) => s.seat));
    let seat = 0;
    while (taken.has(seat)) seat++;
    const s: Session = { seat, account: "", userId: "", auth: 0, resume: newTicket(), name: "Guest", chatId: "", avatar: "", walk: "", playtime: 0, videoProgress: 0, settings: {}, joinedAt: Date.now(), ready: false, lastAttack: 0, revives: 0, busy: false };
    this.sessions.set(client.sessionId, s); // the seat is taken before anything is awaited

    const who = await this.identify(options);
    s.account = who?.id ?? "";
    s.chatId = who && !who.dev ? who.id : "";
    s.name = this.nameOf(who, options);
    s.avatar = look(options?.avatar);
    s.walk = text(options?.walk, 40);

    const { doc, stored, claimed } = who ? await this.load(who) : { doc: null, stored: false, claimed: false };
    if (this.sessions.get(client.sessionId) !== s) return; // left meanwhile
    if (stored) s.userId = s.account;
    if (s.account) this.kickOthers(s, s.account);
    // Progress only ever comes from this side: the stored save, else what the server still holds
    // from a lost connection. A page may say no more than that its opening fight is won, which is
    // worth a new base.
    let save: Progress | null = doc;
    if (!doc?.tutorialDone) {
      const back = take<Progress>(options?.resume, s.account);
      if (back) {
        s.resume = options.resume;
        for (const [sid, o] of this.sessions) if (o !== s && o.resume === s.resume) this.clients.find((c) => c.sessionId === sid)?.leave(4000); // the dead link
      }
      if (back?.tutorialDone) save = back;
      else if (options?.tutorialDone === true) save = { tutorialDone: true, cash: ECONOMY.startCash };
    }
    s.playtime = doc?.playtime ?? save?.playtime ?? 0;
    s.videoProgress = save?.videoProgress ?? doc?.videoProgress ?? 0;
    s.settings = { ...settings(doc?.settings), ...settings(options?.settings) };
    this.seat(s, { ...save, daily: save?.daily ?? doc?.daily });
    this.track(s);
    s.ready = true;
    if (claimed) void this.save(s);
    this.sendRoster();
  }

  private playtime(s: Session) {
    return s.playtime + (Date.now() - s.joinedAt) / 1000;
  }

  private async save(s: Session): Promise<void> {
    const players = getPlayers();
    if (!s.ready || !s.userId || !players) return;
    try {
      await players.updateOne({ _id: s.userId }, { $set: { ...this.progress(s), username: s.name, settings: s.settings, updatedAt: new Date() } }, { upsert: true });
    } catch (err) {
      console.warn("[room] save failed", err);
    }
  }

  private reports(only?: Session): Report[] {
    return (only ? [only] : [...this.sessions.values()])
      .filter((s) => s.ready && s.chatId)
      .map((s) => ({ id: s.chatId, kills: this.sim.teams[s.seat].kills, cash: this.sim.teams[s.seat].cash, playtime: this.playtime(s), army: this.sim.cloneCount(s.seat) }));
  }

  async onLeave(client: Client) {
    const s = this.sessions.get(client.sessionId);
    if (!s) return;
    if (s.ready) {
      park(s.resume, s);
      const stats = this.reports(s);
      await this.save(s);
      void report(stats);
    }
    if (this.sessions.get(client.sessionId) !== s) return;
    this.sessions.delete(client.sessionId);
    if (s.ready) this.mp.bot(s.seat);
    this.sendRoster();
    if (this.isPrivate && !this.sessions.size) this.emptyTimer = this.clock.setTimeout(() => { void this.disconnect(); }, PRIVATE_EMPTY_MS);
  }

  async onDispose(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => this.save(s)));
  }
}
