// Every server-side Bloxity call (https://docs.bloxity.io/#html5). Reporting needs the
// BLOXITY_REPORT_TOKEN and BLOXITY_GAME_ID that hosting injects; without them it does nothing,
// which keeps local development from touching anything.
import { matchMaker } from "colyseus";
import { GAME_SLUG, VIDEO_ITEM } from "./constants.js";

const API = (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const TOKEN = process.env.BLOXITY_REPORT_TOKEN || "";
const GAME = process.env.BLOXITY_GAME_ID || "";
export const canReport = () => !!(TOKEN && GAME);

async function call(path: string, body?: unknown, token = TOKEN): Promise<any> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      console.warn(`[bloxity] ${path} -> ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn(`[bloxity] ${path} failed`, (err as Error).message);
    return null;
  }
}

export interface Identity {
  id: string;
  name: string;
  carriedFrom: string[];
}

// Never trust an id the client sends: ask Bloxity whose token this is.
export async function verifyToken(token: unknown): Promise<Identity | null> {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  const r = await call("/v1/auth/game-token/verify", { gameSlug: GAME_SLUG }, token);
  const u = r?.user;
  if (!u?._id || r.valid === false) return null;
  return { id: String(u._id), name: String(u.displayName || u.username || "Player"), carriedFrom: Array.isArray(r.carriedFrom) ? r.carriedFrom.map(String) : [] };
}

// Did this player really finish that rewarded video? A token verifies once.
export async function verifyAd(rewardToken: unknown, placement: string): Promise<boolean> {
  // Local testing has no real ads; production never accepts this.
  if (process.env.NODE_ENV !== "production" && rewardToken === "dev") return true;
  if (typeof rewardToken !== "string" || !rewardToken || rewardToken.length > 2048) return false;
  const r = await call("/v1/ads/reward/verify", { gameSlug: GAME_SLUG, rewardToken }, "");
  return r?.valid === true && (!r.placement || r.placement === placement);
}

// --- Stats, leaderboards, badges ----------------------------------------------------------
export interface Report {
  id: string;
  kills: number;
  cash: number;
  playtime: number;
  army: number;
}

export const BOARDS = [
  { id: "kills", label: "Eliminations", order: "desc", mode: "best", format: "number" },
  { id: "cash", label: "Richest Tycoons", order: "desc", mode: "best", format: "compact" },
];

const BADGES = [
  { key: "first_blood", name: "First Blood", description: "Eliminate your first rival", icon: "⚔️", rarity: "common", has: (r: Report) => r.kills >= 1 },
  { key: "full_army", name: "Full Army", description: "Have three clones at once", icon: "👥", rarity: "common", has: (r: Report) => r.army >= 3 },
  { key: "warrior", name: "Warrior", description: "25 eliminations", icon: "🗡️", rarity: "uncommon", has: (r: Report) => r.kills >= 25 },
  { key: "tycoon", name: "Tycoon", description: "Hold $5,000", icon: "💰", rarity: "rare", has: (r: Report) => r.cash >= 5000 },
  { key: "legend", name: "Legend", description: "100 eliminations", icon: "👑", rarity: "epic", has: (r: Report) => r.kills >= 100 },
];

export async function report(list: Report[]): Promise<void> {
  if (!canReport() || !list.length) return;
  const uid = (r: Report) => `legion_${r.id}`;
  await Promise.all([
    call(`/v1/games/${GAME}/stats`, {
      definitions: [
        { key: "kills", label: "Eliminations", type: "number", sortOrder: 1 },
        { key: "cash", label: "Cash", type: "currency", sortOrder: 2 },
        { key: "playtime", label: "Play time", type: "seconds", sortOrder: 3 },
      ],
      players: list.map((r) => ({ userId: uid(r), values: { kills: r.kills, cash: r.cash, playtime: Math.floor(r.playtime) } })),
    }),
    call(`/v1/leaderboards/hosted/${GAME}/report`, {
      boards: BOARDS,
      scores: list.flatMap((r) => [{ board: "kills", userId: uid(r), score: r.kills }, { board: "cash", userId: uid(r), score: r.cash }]),
    }),
    call(`/v1/game-badges/hosted/${GAME}/award`, { awards: list.flatMap((r) => BADGES.filter((b) => b.has(r)).map((b) => ({ userId: uid(r), key: b.key }))) }),
  ]);
}

// --- Events (Double Cash weekends) and video rewards ----------------------------------------
// Live values of the knobs below; the rooms read them every tick.
export const knobs = { cashMultiplier: 1, brawlers: 13 };

const KNOBS = [
  { key: "cashMultiplier", kind: "multiplier", group: "reward", role: "coins", label: "Cash multiplier", describe: "Multiplies the cash from every elimination", min: 0, max: 5, default: 1, tags: ["generous"], visible: true },
  { key: "brawlers", kind: "number", group: "spawn", role: "bonusSpawn", label: "Brawlers", describe: "Neutral Brawlers on the battlefield", min: 6, max: 13, step: 1, default: 13, tags: ["chaotic"], visible: true },
];

let started = false;
export function startPlatform(): void {
  if (started || !canReport()) return;
  started = true;
  const slug = process.env.BLOXITY_GAME_SLUG ? { gameSlug: GAME_SLUG } : {};
  const retry = async (send: () => Promise<unknown>) => {
    if (!(await send())) setTimeout(() => retry(send), 30_000).unref();
  };
  void retry(() => call(`/v1/game-badges/hosted/${GAME}/declare`, { ...slug, badges: BADGES.map(({ has, ...b }) => b) }));
  void retry(() => call(`/v1/game-events/hosted/${GAME}/declare`, { ...slug, knobs: KNOBS }));
  void retry(() =>
    call(`/v1/video-rewards/hosted/${GAME}/declare`, {
      gameSlug: GAME_SLUG,
      revive: { enabled: true, perRun: 1 },
      items: [{ id: VIDEO_ITEM.id, name: "Cash Stash", description: `Watch ${VIDEO_ITEM.videos} videos for $${VIDEO_ITEM.cash}`, videos: VIDEO_ITEM.videos, kind: "repeatable" }],
    }),
  );
  setInterval(async () => {
    const r = await call(`/v1/game-events/hosted/${GAME}/active?gameSlug=${encodeURIComponent(GAME_SLUG)}`);
    if (!r) return;
    const num = (v: unknown, def: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def);
    knobs.cashMultiplier = num(r.knobs?.cashMultiplier, 1, 0, 5);
    knobs.brawlers = num(r.knobs?.brawlers, 13, 6, 13);
  }, 60_000).unref();
}

// --- Room list for the game page ("Open Rooms") -----------------------------------------------
export function installRoomReporter(): void {
  const url = (process.env.MATCHMAKER_REPORT_URL || "").replace(/\/$/, "");
  if (!url || !canReport()) return;
  setInterval(async () => {
    try {
      const all = (await matchMaker.query({})) as any[];
      const rooms = all
        .filter((r) => !r.private)
        .map((r) => ({ colyseusRoomId: r.roomId, name: r.name, clients: r.clients, maxClients: r.maxClients, locked: !!r.locked, private: false, started: !!r.metadata?.started, metadata: r.metadata ?? {} }));
      await fetch(`${url}/${GAME}/rooms`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ podName: process.env.POD_NAME || process.env.HOSTNAME || "", players: rooms.reduce((n, r) => n + r.clients, 0), rooms }),
        signal: AbortSignal.timeout(4_000),
      });
    } catch {
      // The next beat tries again.
    }
  }, 2000).unref();
}
