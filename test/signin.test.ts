// Signing in, guest saves and lost connections: whose progress a player gets, and only from the server.
import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlayersForTest } from "../src/db.js";
import { DAILY, ECONOMY } from "../src/game/config.js";
import { BASES, worldX, worldZ } from "../src/game/sim/layout.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (c: any) => {
  const got: any = {};
  for (const type of ["welcome", "roster", "teams", "auth", "priv", "s", "base", "item"]) c.onMessage(type, (m: any) => (got[type] = m));
  c.onLeave((code: number) => (got.left = code));
  c.send("ready");
  return got;
};
const PROGRESS = { tutorialDone: true, cash: 700, kills: 12, goal: 1, goalKills: 2, weapon: "katana", baseLevel: 1, clones: ["clone", "boxer"], machines: ["clone", "boxer"], cauldron: true, videoProgress: 2, playtime: 60 };

describe("sign-in and progress", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  const realFetch = globalThis.fetch;
  const docs = new Map<string, any>();
  // token -> what Bloxity says about it; null = refused.
  const tokens: Record<string, any> = {};

  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    docs.clear();
    for (const k of Object.keys(tokens)) delete tokens[k];
    __setPlayersForTest({
      findOne: async (q: any) => structuredClone(docs.get(q._id) ?? null),
      updateOne: async (q: any, u: any) => void docs.set(q._id, { _id: q._id, ...docs.get(q._id), ...structuredClone(u.$set) }),
      findOneAndUpdate: async (q: any, u: any) => {
        const d = docs.get(q._id);
        if (!d || d.tutorialDone !== q.tutorialDone || (d.usedBy !== undefined && d.usedBy !== q.$or[1].usedBy)) return null;
        const before = structuredClone(d);
        Object.assign(d, u.$set);
        return before;
      },
    } as any);
    globalThis.fetch = (async (url: any, init: any) => {
      if (!String(url).includes("/v1/auth/game-token/verify")) return realFetch(url, init);
      const t = tokens[String(init.headers.authorization).replace("Bearer ", "")];
      return new Response(JSON.stringify(t ?? { valid: false }), { status: t ? 200 : 401 });
    }) as any;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    __setPlayersForTest(null);
  });
  const account = (id: string, ...carriedFrom: string[]) => (tokens[`t-${id}`] = { valid: true, user: { _id: id, displayName: id }, carriedFrom });
  const join = async (options: any = {}, room?: any) => {
    room ??= await colyseus.createRoom("ragdoll", {});
    const c = await colyseus.connectTo(room, options);
    const got = listen(c);
    await sleep(120);
    return { room, c, got };
  };

  it("copies a guest save into one account only", async () => {
    docs.set("g1", { _id: "g1", ...PROGRESS });
    account("ann", "g1");
    account("bob", "g1");
    const a = await join({ token: "t-ann" });
    assert.strictEqual(a.room.sim.teams[0].cash, 700);
    assert.strictEqual(a.got.welcome.videoProgress, 2, "watched videos come along");
    assert.strictEqual(docs.get("g1").usedBy, "ann");
    assert.strictEqual(docs.get("ann").cash, 700, "stored at once");
    assert.strictEqual(docs.get("ann").usedBy, undefined);
    const b = await join({ token: "t-bob" });
    assert.strictEqual(b.room.sim.teams[0].cash, ECONOMY.startCash, "the second account starts new");
    docs.delete("ann"); // the server stopped before the copy was stored
    const again = await join({ token: "t-ann" });
    assert.strictEqual(again.room.sim.teams[0].cash, 700, "the same account may ask again");
  });

  const atChest = (room: any) => {
    const h = room.sim.fighters[room.sim.teams[0].hero];
    h.report = null;
    h.x = h.px = worldX(BASES[0], 9.6, 10);
    h.z = h.pz = worldZ(BASES[0], 9.6, 10);
  };

  it("opens the daily chest once a day for an account, stores it, and never for a guest", async () => {
    docs.set("ann", { _id: "ann", ...PROGRESS });
    account("ann");
    const a = await join({ token: "t-ann" });
    await sleep(300);
    assert.deepStrictEqual([a.got.teams.me.daily.ready, a.got.teams.me.daily.member, a.got.teams.me.daily.quests.length], [true, true, 3]);
    a.c.send("chest");
    await sleep(80);
    assert.strictEqual(a.room.sim.teams[0].cash, 700, "not from across the base");
    atChest(a.room);
    a.c.send("chest");
    a.c.send("chest");
    await sleep(150);
    assert.strictEqual(a.room.sim.teams[0].cash, 700 + DAILY.chest[0], "paid once");
    assert.strictEqual(a.got.teams.me.daily.ready, false);
    assert.strictEqual(docs.get("ann").cash, 700 + DAILY.chest[0], "stored at once, with the cash");
    assert.strictEqual(docs.get("ann").daily.chest, 1);
    const quests = docs.get("ann").daily.quests.map((q: any) => q.id);
    await a.c.leave();
    await sleep(120);
    const b = await join({ token: "t-ann" });
    await sleep(300);
    assert.strictEqual(b.got.teams.me.daily.ready, false, "not again by coming back");
    assert.deepStrictEqual(b.got.teams.me.daily.quests.map((q: any) => q.id), quests, "the same quests all day");
    const g = await join({ tutorialDone: true });
    g.room.mp.join(0, { ...PROGRESS }, "Guest");
    atChest(g.room);
    g.c.send("chest");
    await sleep(400);
    assert.strictEqual(g.room.sim.teams[0].cash, 700);
    assert.deepStrictEqual([g.got.teams.me.daily.ready, g.got.teams.me.daily.member, g.got.teams.me.daily.quests.length], [false, false, 3], "a guest has quests, but no chest");
  });

  it("keeps today's chest and quests through a restart, and through signing in after one", async () => {
    docs.set("ann", { _id: "ann", ...PROGRESS });
    account("ann");
    const a = await join({ token: "t-ann" });
    atChest(a.room);
    a.c.send("chest");
    a.room.mp.seats[0].daily.quests[0].n = 3;
    await sleep(100);
    const before = structuredClone(a.room.mp.seats[0].daily);
    a.c.send("reset");
    await sleep(150);
    assert.deepStrictEqual(a.room.mp.seats[0].daily, before);
    assert.deepStrictEqual(docs.get("ann").daily, before);
    assert.strictEqual(docs.get("ann").tutorialDone, false);
    await a.c.leave();
    await sleep(120);
    const b = await join({ token: "t-ann", tutorialDone: true }); // the opening fight was won offline meanwhile
    assert.deepStrictEqual(b.room.mp.seats[0].daily, before);
    await b.c.leave();
    await sleep(120);
    docs.get("ann").tutorialDone = false;
    const g = await join({ tutorialDone: true });
    g.c.send("auth", { token: "t-ann" });
    await sleep(150);
    assert.deepStrictEqual(g.room.mp.seats[0].daily, before, "a guest who signs in takes on what the account collected");
    assert.strictEqual(g.room.mp.seats[0].member, true);
  });

  it("leaves an account with progress, and the guest save, untouched", async () => {
    docs.set("g1", { _id: "g1", ...PROGRESS });
    docs.set("ann", { _id: "ann", tutorialDone: true, cash: 50 });
    account("ann", "g1");
    const { room } = await join({ token: "t-ann" });
    assert.strictEqual(room.sim.teams[0].cash, 50);
    assert.strictEqual(docs.get("g1").usedBy, undefined);
  });

  it("signs a guest in without leaving the room, keeping what they just played", async () => {
    account("ann");
    const { room, c, got } = await join({ tutorialDone: true });
    const friend = await join({}, room);
    room.sim.teams[0].cash = 432;
    c.send("auth", { token: "t-ann" });
    await sleep(150);
    assert.deepStrictEqual(got.auth, { ok: true });
    assert.strictEqual(got.left, undefined);
    assert.strictEqual(room.clients.length, 2);
    assert.strictEqual(room.sim.teams[0].cash, 432);
    assert.strictEqual(docs.get("ann").cash, 432);
    assert.strictEqual(friend.got.roster[0].name, "ann");
    assert.strictEqual(friend.got.roster[0].id, "ann");
  });

  it("switches to the account's own save, and carries nothing on to the next account", async () => {
    docs.set("ann", { _id: "ann", ...PROGRESS, cash: 5000 });
    account("ann");
    account("bob");
    const { room, c, got } = await join({ tutorialDone: true });
    room.sim.teams[0].cash = 432;
    c.send("auth", { token: "t-ann" });
    await sleep(150);
    assert.strictEqual(room.sim.teams[0].cash, 5000);
    assert.strictEqual(room.sim.teams[0].level, 1);
    room.sim.teams[0].cash = 5100;
    c.send("auth", { token: "t-bob" });
    await sleep(150);
    assert.strictEqual(docs.get("ann").cash, 5100, "the first account is saved first");
    assert.strictEqual(room.sim.teams[0].cash, ECONOMY.startCash);
    assert.strictEqual(docs.get("bob").tutorialDone, false);
    c.send("auth", { token: "" });
    await sleep(150);
    assert.strictEqual(got.roster[0].id, "", "signed out: a guest again");
    room.sim.teams[0].cash = 9;
    await c.leave();
    await sleep(100);
    assert.notStrictEqual(docs.get("bob").cash, 9);
  });

  it("goes on as a guest when a sign-in is refused", async () => {
    const { room, c, got } = await join({ tutorialDone: true });
    room.sim.teams[0].cash = 432;
    c.send("auth", { token: "nonsense" });
    await sleep(150);
    assert.deepStrictEqual(got.auth, { ok: false });
    assert.strictEqual(room.sim.teams[0].cash, 432);
    assert.strictEqual(docs.size, 0);
  });

  it("gives a guest their progress back after a lost connection, once, and stores nothing", async () => {
    const { room, c, got } = await join({ tutorialDone: true });
    room.sim.teams[0].cash = 432;
    await c.leave();
    await sleep(100);
    const resume = got.welcome.resume;
    const back = await join({ tutorialDone: true, resume });
    assert.strictEqual(back.room.sim.teams[0].cash, 432);
    const copy = await join({ tutorialDone: true, resume: "made-up" });
    assert.strictEqual(copy.room.sim.teams[0].cash, ECONOMY.startCash);
    assert.strictEqual(docs.size, 0);
  });

  it("lets a returning page take over from its dead link", async () => {
    const { room, got } = await join({ tutorialDone: true });
    room.sim.teams[0].cash = 432;
    const back = await join({ tutorialDone: true, resume: got.welcome.resume }, room);
    assert.strictEqual(room.sim.teams[back.got.welcome.seat].cash, 432);
    assert.strictEqual(got.left, 4000);
  });

  it("never hands one account's held progress to another", async () => {
    account("ann");
    account("bob");
    const { room, c, got } = await join({ token: "t-ann", tutorialDone: true });
    room.sim.teams[0].cash = 432;
    await c.leave();
    await sleep(100);
    const b = await join({ token: "t-bob", resume: got.welcome.resume });
    assert.strictEqual(b.room.sim.teams[0].cash, ECONOMY.startCash);
  });
});
