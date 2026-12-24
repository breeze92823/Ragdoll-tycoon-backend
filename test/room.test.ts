import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { ROOM_MAX_CLIENTS } from "../src/constants.js";
import { __setPlayersForTest } from "../src/db.js";
import { CLONE_TYPES, ECONOMY } from "../src/game/config.js";
import { BASES, worldX, worldZ } from "../src/game/sim/layout.js";
import { decodeSnapshot, toServer } from "../src/game/sim/protocol.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (c: any) => {
  const got: any = { snaps: [], priv: [] };
  for (const type of ["welcome", "roster", "teams", "base"]) c.onMessage(type, (m: any) => (got[type] = m));
  c.onMessage("priv", (m: any) => got.priv.push(m));
  c.onMessage("emote", (m: any) => (got.emote = m));
  c.onMessage("s", (m: Uint8Array) => got.snaps.push(m));
  c.send("ready");
  return got;
};

describe("battle room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("seats five players, fills the rest with bots and streams the battle", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    assert.strictEqual(room.maxClients, ROOM_MAX_CLIENTS);
    assert.strictEqual(ROOM_MAX_CLIENTS, 5);
    const a = await colyseus.connectTo(room, { name: "Ann" });
    const ga = listen(a);
    const b = await colyseus.connectTo(room, { name: "Bo", tutorialDone: true, save: { tutorialDone: true, cash: 99999, kills: 500, baseLevel: 3 } });
    const gb = listen(b);
    await sleep(400);
    assert.strictEqual(ga.roster.filter((r: any) => r.human).length, 2);
    assert.strictEqual(ga.roster.length, 5);
    assert.ok(gb.snaps.length >= 4, "snapshots arrive");
    const snap = decodeSnapshot(gb.snaps.at(-1), 1);
    const heroes = snap.fighters.filter((f: any) => f?.kind === "hero");
    assert.strictEqual(heroes.length, 5);
    const mine = heroes.find((f: any) => f.team === 0);
    assert.ok(mine.player, "seat 1 is rotated to team 0");
    assert.ok(Math.abs(mine.x) < 2 && mine.z > 30, "and to the local base");
    assert.deepStrictEqual(gb.teams.teams[1], [ECONOMY.startCash, 0], "progress sent by a page is ignored");
    assert.strictEqual(room.sim.teams[1].level, 0);
    assert.strictEqual(gb.teams.me.stage, "cauldron", "but the opening fight is not repeated");
  });

  it("moves a player where they report, within bounds, and swings for them", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, {});
    const g = listen(a);
    await sleep(200);
    const h = room.sim.fighters[room.sim.teams[0].hero];
    const { x, z } = h;
    a.send("p", [h.uid & 0xffff, x + 1, 0, z - 1, 0, 0, 0, 0, 1]);
    await sleep(200);
    assert.ok(Math.hypot(h.x - x - 1, h.z - z + 1) < 0.6, "follows the report");
    a.send("p", [h.uid & 0xffff, -80, 0, -80, 0, 0, 0, 0, 1]);
    await sleep(100);
    assert.ok(Math.hypot(h.x - x, h.z - z) < 8, "no teleporting");
    a.send("atk", { useFace: true, yaw: 1, mx: 0, mz: 0 });
    await sleep(150);
    assert.ok(h.swing > 0 || h.act !== 0, "the swing started");
  });

  it("turns every seat's world so its own base is base 0, and back again", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    await colyseus.connectTo(room, {});
    const b = await colyseus.connectTo(room, {});
    const g = listen(b);
    await sleep(250);
    const mine = decodeSnapshot(g.snaps.at(-1), 1).fighters.find((f: any) => f?.kind === "hero" && f.team === 0);
    const h = room.sim.fighters[room.sim.teams[1].hero];
    const [x, z] = toServer(mine.x, mine.z, 1);
    assert.ok(Math.hypot(x - h.x, z - h.z) < 0.05, "local position maps back onto the server's");
  });

  it("shields a newcomer at home and tells everyone, until they leave", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, {});
    const ga = listen(a);
    const b = await colyseus.connectTo(room, {});
    const gb = listen(b);
    await sleep(300);
    const h = room.sim.fighters[room.sim.teams[0].hero];
    const seen = () => decodeSnapshot(gb.snaps.at(-1), 1).fighters.find((f: any) => f?.kind === "hero" && f.team === 4).shield;
    assert.strictEqual(seen(), 1, "the other player sees it");
    h.report = null;
    h.x = h.px = worldX(BASES[0], 0, 20);
    h.z = h.pz = worldZ(BASES[0], 0, 20);
    await sleep(250);
    assert.strictEqual(seen(), 0);
    assert.deepStrictEqual(ga.priv.filter((e: any) => e.type === "shield"), [{ type: "shield", text: "left" }]);
  });

  it("hands a base back to a bot when its player leaves, and relays emotes", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, {});
    const b = await colyseus.connectTo(room, {});
    const gb = listen(b);
    await sleep(150);
    a.send("emote", "wave");
    await sleep(100);
    assert.deepStrictEqual(gb.emote, { seat: 0, id: "wave" });
    await a.leave();
    await sleep(200);
    assert.strictEqual(room.sim.fighters[room.sim.teams[0].hero].player, false);
    assert.strictEqual(gb.roster.filter((r: any) => r.human).length, 1);
  });

  it("keeps progress and settings on the server, and wipes them on restart", async () => {
    const docs = new Map<string, any>([["dev-kim", { _id: "dev-kim", tutorialDone: true, cash: 900, settings: { music: 0.2 } }]]);
    __setPlayersForTest({
      findOne: async (q: any) => docs.get(q._id) ?? null,
      updateOne: async (q: any, u: any) => void docs.set(q._id, { ...docs.get(q._id), ...u.$set }),
    } as any);
    try {
      const room: any = await colyseus.createRoom("ragdoll", {});
      const a = await colyseus.connectTo(room, { devId: "dev-kim", save: { tutorialDone: true, cash: 5 }, settings: { sfx: 9 } });
      let wiped = false;
      a.onMessage("reset", () => (wiped = true));
      const g = listen(a);
      await sleep(400);
      assert.strictEqual(g.teams.teams[0][0], 900, "the stored save wins");
      assert.deepStrictEqual(g.welcome.settings, { music: 0.2, sfx: 1 });
      a.send("settings", { quality: "low", junk: 1 });
      a.send("reset");
      await sleep(150);
      assert.ok(wiped);
      assert.strictEqual(docs.get("dev-kim").tutorialDone, false);
      assert.deepStrictEqual(docs.get("dev-kim").settings, { music: 0.2, sfx: 1, quality: "low" });
    } finally {
      __setPlayersForTest(null);
    }
  });

  it("decides every base purchase itself and sends it to everyone", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, { tutorialDone: true });
    room.mp.join(0, { tutorialDone: true, cash: 100, clones: ["clone", "boxer"], machines: ["clone"], cauldron: true }, "Ann");
    const ga = listen(a);
    const b = await colyseus.connectTo(room, {});
    const gb = listen(b);
    await sleep(200);
    const team = room.sim.teams[0];
    const hero = room.sim.fighters[team.hero];
    const ask = async (type: string, m?: unknown) => {
      ga.base = null;
      a.send(type, m);
      await sleep(90);
      return ga.base;
    };
    assert.strictEqual(await ask("evolve"), null, "not from the other side of the base");
    assert.strictEqual(team.level, 0);
    hero.report = null;
    hero.x = room.sim.fighters[team.hero].px = worldX(BASES[0], -8.5, -8.5);
    hero.z = worldZ(BASES[0], -8.5, -8.5);
    assert.deepStrictEqual(await ask("evolve"), { done: "evolved" });
    assert.deepStrictEqual(await ask("evolve"), { refused: "cash" });
    assert.strictEqual(team.level, 1);
    assert.deepStrictEqual(await ask("buy", "tall"), { refused: "cash" });
    assert.deepStrictEqual(await ask("buy", "medic"), { refused: "locked" });
    assert.deepStrictEqual(await ask("buy", { type: "tall" }), { refused: "unknown" });
    team.cash = CLONE_TYPES.tall.price + 1;
    assert.deepStrictEqual(await ask("buy", "tall"), { done: "bought" });
    assert.strictEqual(ga.teams.teams[0][0], 1);
    assert.strictEqual(team.owned, ga.teams.me.owned);
    assert.deepStrictEqual(await ask("assign", { slot: 2, type: "tall" }), { refused: "locked" });
    assert.deepStrictEqual(await ask("assign", { slot: 0, type: "sumo" }), { refused: "unowned" });
    assert.deepStrictEqual(await ask("assign", null), { refused: "unknown" });
    assert.deepStrictEqual(await ask("assign", { slot: 0, type: "boxer" }), { done: "assigned" });
    await sleep(120);
    // Seen by the other player, whose own base is base 0: the first seat's is their base 4.
    const snap = decodeSnapshot(gb.snaps.at(-1), 1);
    assert.deepStrictEqual(snap.bases[4], { level: 1, cauldron: true });
    assert.deepStrictEqual(snap.machines[4].map((m: any) => m.type), ["boxer", "tall", ""]);
  });

  it("trains clones, tells everyone, and keeps it for the next visit", async () => {
    const docs = new Map<string, any>([["dev-drill", { _id: "dev-drill", tutorialDone: true, cash: 6000, goal: 3, baseLevel: 1, clones: ["clone", "boxer"], machines: ["clone", "boxer"], cauldron: true, brews: 2 }]]);
    __setPlayersForTest({
      findOne: async (q: any): Promise<any> => docs.get(q._id) ?? null,
      updateOne: async (q: any, u: any): Promise<void> => void docs.set(q._id, { ...docs.get(q._id), ...u.$set }),
    } as any);
    try {
      const room: any = await colyseus.createRoom("ragdoll", {});
      const a = await colyseus.connectTo(room, { devId: "dev-drill" });
      const ga = listen(a);
      const b = await colyseus.connectTo(room, {});
      const gb = listen(b);
      await sleep(250);
      const ask = async (m?: unknown) => {
        ga.base = null;
        a.send("train", m);
        await sleep(90);
        return ga.base;
      };
      assert.deepStrictEqual(await ask("boxer"), { done: "trained" });
      assert.deepStrictEqual(await ask("boxer"), { done: "trained" });
      assert.deepStrictEqual(await ask("boxer"), { refused: "cash" });
      assert.deepStrictEqual(await ask("medic"), { refused: "unowned" });
      assert.deepStrictEqual(await ask({ x: 1 }), { refused: "unknown" });
      await sleep(300);
      assert.strictEqual(ga.teams.training[0][1], "2");
      assert.strictEqual(gb.teams.training[0][1], "2", "the others see it too");
      await a.leave();
      await sleep(200);
      assert.deepStrictEqual(docs.get("dev-drill").training, { boxer: 2 });
      assert.ok(Number.isInteger(docs.get("dev-drill").brews));
      const again = await colyseus.connectTo(room, { devId: "dev-drill" });
      listen(again);
      await sleep(250);
      assert.strictEqual(room.sim.teams[0].training[1], 2);
      again.send("reset");
      await sleep(150);
      assert.deepStrictEqual(docs.get("dev-drill").training, {}, "a restart wipes it");
    } finally {
      __setPlayersForTest(null);
    }
  });

  it("saves the base, and loads saves from before bases existed", async () => {
    const old = { _id: "dev-old", tutorialDone: true, cash: 640, kills: 33, goal: 1, goalKills: 4, weapon: "katana" };
    const docs = new Map<string, any>([["dev-old", old]]);
    __setPlayersForTest({
      findOne: async (q: any) => docs.get(q._id) ?? null,
      updateOne: async (q: any, u: any) => void docs.set(q._id, { ...docs.get(q._id), ...u.$set }),
    } as any);
    try {
      const room: any = await colyseus.createRoom("ragdoll", {});
      const a = await colyseus.connectTo(room, { devId: "dev-old" });
      const g = listen(a);
      await sleep(400);
      assert.deepStrictEqual(g.teams.teams[0], [640, 33]);
      assert.strictEqual(g.teams.me.stage, "cauldron");
      a.send("buy", "boxer");
      await sleep(100);
      room.sim.teams[0].cauldron = true;
      await a.leave();
      await sleep(200);
      const saved = docs.get("dev-old");
      for (const k of ["cash", "kills", "goal", "goalKills", "weapon"] as const) assert.strictEqual(saved[k], old[k], k);
      assert.deepStrictEqual([saved.baseLevel, saved.clones, saved.machines, saved.cauldron], [0, ["clone", "boxer"], ["clone", "", ""], true]);
    } finally {
      __setPlayersForTest(null);
    }
  });

  it("pays a video item only after enough verified videos", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, { tutorialDone: true });
    listen(a);
    await sleep(150);
    for (let i = 0; i < 3; i++) {
      a.send("item", { id: "cash-stash", token: "dev" });
      await sleep(80);
    }
    assert.strictEqual(room.sim.teams[0].cash >= 500, true);
  });
});
