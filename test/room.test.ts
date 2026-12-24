import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { ROOM_MAX_CLIENTS } from "../src/constants.js";
import { __setPlayersForTest } from "../src/db.js";
import { decodeSnapshot, toServer } from "../src/game/sim/protocol.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (c: any) => {
  const got: any = { snaps: [], priv: [] };
  for (const type of ["welcome", "roster", "teams"]) c.onMessage(type, (m: any) => (got[type] = m));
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
    const b = await colyseus.connectTo(room, { name: "Bo", save: { tutorialDone: true, cash: 250, kills: 3 } });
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
    assert.strictEqual(gb.teams.teams[1][0], 250, "a player with nothing stored keeps what their page held");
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

  it("pays a video item only after enough verified videos", async () => {
    const room: any = await colyseus.createRoom("ragdoll", {});
    const a = await colyseus.connectTo(room, { save: { tutorialDone: true, cash: 0 } });
    listen(a);
    await sleep(150);
    for (let i = 0; i < 3; i++) {
      a.send("item", { id: "cash-stash", token: "dev" });
      await sleep(80);
    }
    assert.strictEqual(room.sim.teams[0].cash >= 500, true);
  });
});
