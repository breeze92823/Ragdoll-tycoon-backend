// The safe-update checks that need a server (docs/updates/safe-updates.md, sections 4 and 6): the
// version check and old tabs, switches in a running room, sample and damaged saves through a room,
// rooms that save when the server stops, and the shared rules matching the frontend.
import assert from "assert";
import { existsSync, readdirSync, readFileSync } from "fs";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setPlayersForTest, __setSettingsForTest } from "../src/db.js";
import { SWITCHES, isOn, setSwitches } from "../src/game/sim/switches.js";
import { GAME_VERSION, VERSION_REFUSED } from "../src/game/sim/version.js";
import { BattleRoom } from "../src/rooms/BattleRoom.js";
import { refreshSwitches } from "../src/switches.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (c: any) => {
  const got: any = { switches: [] };
  for (const type of ["welcome", "roster", "teams"]) c.onMessage(type, (m: any) => (got[type] = m));
  c.onMessage("switches", (m: any) => got.switches.push(m));
  c.onMessage("s", () => {});
  c.send("ready");
  return got;
};
const SAMPLES = readdirSync(new URL("./saves/", import.meta.url)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(new URL(`./saves/${f}`, import.meta.url), "utf8")));
const core = ({ v, daily, ...rest }: any) => rest;
const FIELDS = ["tutorialDone", "cash", "kills", "goal", "goalKills", "weapon", "baseLevel", "clones", "machines", "cauldron", "brews", "training"];
const pick = (o: any) => Object.fromEntries(FIELDS.map((k) => [k, o[k]]));

describe("safe updates", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  const docs = new Map<string, any>();
  const strict = BattleRoom.strictVersion;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    docs.clear();
    __setPlayersForTest({
      findOne: async (q: any) => structuredClone(docs.get(q._id) ?? null),
      updateOne: async (q: any, u: any) => void docs.set(q._id, { _id: q._id, ...docs.get(q._id), ...structuredClone(u.$set) }),
      findOneAndUpdate: async () => null,
    } as any);
  });
  afterEach(() => {
    BattleRoom.strictVersion = strict;
    __setPlayersForTest(null);
    __setSettingsForTest(null);
    delete (SWITCHES as any).testFeature;
    setSwitches(null);
  });
  const refused = async (room: any, options: any) => {
    try {
      const c = await colyseus.connectTo(room, options);
      await c.leave();
    } catch (err: any) {
      return err;
    }
    return null;
  };

  describe("version check", () => {
    it("lets the same build in and tells it the version", async () => {
      BattleRoom.strictVersion = true;
      const room: any = await colyseus.createRoom("ragdoll", {});
      const c = await colyseus.connectTo(room, { v: GAME_VERSION });
      const got = listen(c);
      await sleep(150);
      assert.strictEqual(got.welcome.version, GAME_VERSION);
      assert.strictEqual(room.sessions.size, 1);
    });

    it("refuses another build before it takes a seat, so its save is untouched", async () => {
      docs.set("ann", { _id: "ann", tutorialDone: true, cash: 1234, kills: 9 });
      const room: any = await colyseus.createRoom("ragdoll", {});
      listen(await colyseus.connectTo(room, { v: GAME_VERSION, name: "Already here" })); // keeps the room open
      for (const v of [GAME_VERSION - 1, GAME_VERSION + 1, "1"]) {
        const err = await refused(room, { v, devId: "ann" });
        assert.ok(err, `version ${v} is refused`);
        assert.strictEqual(err.code, VERSION_REFUSED, "with the code the page looks for");
      }
      await sleep(100);
      assert.strictEqual(room.sessions.size, 1, "no seat was taken");
      assert.deepStrictEqual(docs.get("ann"), { _id: "ann", tutorialDone: true, cash: 1234, kills: 9 }, "nothing was saved over it");
    });

    it("old tab: in production a page from before the check (no number) is refused", async () => {
      BattleRoom.strictVersion = true;
      const room: any = await colyseus.createRoom("ragdoll", {});
      const here = listen(await colyseus.connectTo(room, { v: GAME_VERSION, name: "Already here" }));
      await sleep(100);
      const err = await refused(room, { name: "Old tab" });
      assert.strictEqual(err?.code, VERSION_REFUSED);
      await sleep(100);
      // The room carries on for everyone else.
      assert.strictEqual(room.sessions.size, 1);
      assert.strictEqual(here.roster.filter((r: any) => r.human).length, 1);
      // A page that joins with no room around: the matchmaker's refusal carries the same code.
      const alone = await colyseus.sdk.joinOrCreate("ragdoll", { name: "Old tab" }).then(() => null, (e: any) => e);
      assert.strictEqual(alone?.code, VERSION_REFUSED);
    });

    it("is strict in production", () => {
      assert.strictEqual(BattleRoom.strictVersion, process.env.NODE_ENV === "production");
    });
  });

  describe("switches", () => {
    it("are all off by default and sent on joining", async () => {
      const room: any = await colyseus.createRoom("ragdoll", {});
      const got = listen(await colyseus.connectTo(room, { v: GAME_VERSION }));
      await sleep(150);
      assert.deepStrictEqual(got.welcome.switches, Object.fromEntries(Object.keys(SWITCHES).map((k) => [k, false])));
    });

    it("turn off and on in a running room, from the database", async () => {
      (SWITCHES as any).testFeature = "test only";
      setSwitches(null);
      let doc: any = { _id: "switches", testFeature: true, notAFeature: true };
      let fail = false;
      __setSettingsForTest({ findOne: async () => { if (fail) throw new Error("db down"); return structuredClone(doc); } } as any);
      const room: any = await colyseus.createRoom("ragdoll", {});
      const got = listen(await colyseus.connectTo(room, { v: GAME_VERSION }));
      await sleep(120);
      assert.strictEqual(got.welcome.switches.testFeature, false, "starts off");

      await refreshSwitches();
      await sleep(80);
      assert.ok(isOn("testFeature"));
      assert.deepStrictEqual(got.switches.at(-1), { testFeature: true }, "the room is told at once, unknown names dropped");

      fail = true;
      await refreshSwitches();
      assert.ok(isOn("testFeature"), "a failed read keeps the current values");
      fail = false;

      doc = { _id: "switches", testFeature: "yes" };
      await refreshSwitches();
      await sleep(80);
      assert.ok(!isOn("testFeature"), "only true turns one on");
      assert.deepStrictEqual(got.switches.at(-1), { testFeature: false });
      assert.strictEqual(got.switches.length, 2, "one message per change");
      assert.ok(room.sim.time > 0.2, "the room kept running");
    });

    it("can be set by SWITCHES_ON where there is no database", async () => {
      (SWITCHES as any).testFeature = "test only";
      process.env.SWITCHES_ON = " testFeature , nope";
      try {
        await refreshSwitches();
        assert.ok(isOn("testFeature"));
        process.env.SWITCHES_ON = "";
        await refreshSwitches();
        assert.ok(!isOn("testFeature"));
      } finally {
        delete process.env.SWITCHES_ON;
      }
    });
  });

  describe("saves through a room", () => {
    it("sample saves of every stage load and store with the same cash, clones, training and goal", async () => {
      assert.ok(SAMPLES.length >= 1);
      for (const sample of SAMPLES) {
        for (const [name, { save, room: expected }] of Object.entries<any>(sample.samples)) {
          const id = `${sample.release}-${name}`;
          docs.set(id, { _id: id, ...structuredClone(save), futureField: { kept: true } });
          const room: any = await colyseus.createRoom("ragdoll", {});
          const c = await colyseus.connectTo(room, { v: GAME_VERSION, devId: id });
          const got = listen(c);
          await sleep(120);
          assert.deepStrictEqual(core(room.mp.serialize(0)), core(expected), `${id} loads`);
          assert.strictEqual(got.teams.teams[0][0], expected.cash, `${id}: the page is told its cash`);
          await c.leave();
          await sleep(80);
          const stored = docs.get(id);
          assert.deepStrictEqual(pick(stored), pick(expected), `${id} is stored as it was`);
          assert.deepStrictEqual(stored.futureField, { kept: true }, `${id}: fields of later updates stay`);
          assert.strictEqual(stored.playtime >= save.playtime, true, `${id}: play time kept`);
        }
      }
    });

    it("a damaged save never stops a player from joining", async () => {
      const bad = [
        { tutorialDone: true, cash: "lots", baseLevel: 99, clones: "all", machines: { a: 1 }, training: null, daily: "today", settings: "loud" },
        { tutorialDone: true, weapons: { owned: ["greatsword"] }, castle: { level: 2 }, extraClones: ["archer"], daily: { day: "x", quests: [null] } },
        { tutorialDone: "yes", playtime: "long", videoProgress: -4 },
      ];
      for (const [n, save] of bad.entries()) {
        docs.set(`bad${n}`, { _id: `bad${n}`, ...save });
        const room: any = await colyseus.createRoom("ragdoll", {});
        const got = listen(await colyseus.connectTo(room, { v: GAME_VERSION, devId: `bad${n}` }));
        await sleep(150);
        assert.ok(got.welcome, `case ${n} joined`);
        assert.ok(Number.isFinite(room.sim.teams[0].cash), `case ${n} has a number for cash`);
      }
    });

    it("a room that is shut down saves its players first", async () => {
      docs.set("sam", { _id: "sam", tutorialDone: true, cash: 500, kills: 3 });
      const room: any = await colyseus.createRoom("ragdoll", {});
      listen(await colyseus.connectTo(room, { v: GAME_VERSION, devId: "sam" }));
      await sleep(120);
      room.sim.teams[0].cash = 4321;
      await room.disconnect();
      await sleep(80);
      assert.strictEqual(docs.get("sam").cash, 4321);
    });
  });

  it("the shared rules are the frontend's, and so are the sample saves", function () {
    const front = new URL("../../Ragdoll-tycoon/", import.meta.url);
    if (!existsSync(new URL("src/sim/", front))) return this.skip();
    const files = ["config.js", "core/math.js", ...readdirSync(new URL("src/sim/", front)).map((f) => `sim/${f}`)];
    const mine = ["config.js", "core/math.js", ...readdirSync(new URL("../src/game/sim/", import.meta.url)).map((f) => `sim/${f}`)];
    assert.deepStrictEqual(mine.sort(), files.slice().sort(), "the same files: run npm run sync");
    for (const f of files) {
      const a = readFileSync(new URL(`src/${f}`, front), "utf8").replace(/\r\n/g, "\n");
      const b = readFileSync(new URL(`../src/game/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
      assert.ok(a === b, `${f} differs from the frontend: run npm run sync`);
    }
    for (const f of readdirSync(new URL("test/saves/", front))) {
      const a = readFileSync(new URL(`test/saves/${f}`, front), "utf8").replace(/\r\n/g, "\n");
      assert.ok(existsSync(new URL(`./saves/${f}`, import.meta.url)), `test/saves/${f} is missing here`);
      assert.ok(a === readFileSync(new URL(`./saves/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"), `test/saves/${f} differs`);
    }
  });
});
