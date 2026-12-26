// Live feature switches (docs/updates/safe-updates.md, section 2). Same pattern as the event knobs in
// bloxity.ts: one live object the rooms read, refreshed every minute. The values come from this
// game's own database, document `switches` in the `settings` collection, e.g.
//   { _id: "switches", someFeature: true }
// so the Bloxity event knobs stay exactly as they are. SWITCHES_ON (names, comma separated) sets
// the values where there is no such document, e.g. locally. Every switch is off otherwise.
import { getSettings } from "./db.js";
import { SWITCHES, setSwitches } from "./game/sim/switches.js";

export const SWITCHES_EVERY_MS = 60_000;

const fromEnv = () => {
  const out: Record<string, boolean> = {};
  for (const name of (process.env.SWITCHES_ON || "").split(",").map((s) => s.trim())) if (name) out[name] = true;
  return out;
};

// Reads the switches once. A failed read keeps the values the rooms already have.
export async function refreshSwitches(): Promise<void> {
  let values: Record<string, unknown> = fromEnv();
  const settings = getSettings();
  if (settings) {
    try {
      const doc = await settings.findOne({ _id: "switches" });
      if (doc) values = { ...values, ...doc };
    } catch (err) {
      console.warn("[switches] read failed: keeping the current values", (err as Error).message);
      return;
    }
  }
  for (const name of Object.keys(values)) if (name !== "_id" && !(name in SWITCHES)) delete values[name];
  if (setSwitches(values)) console.log("[switches]", JSON.stringify(values));
}

let started = false;
export function startSwitches(): void {
  if (started) return;
  started = true;
  void refreshSwitches();
  setInterval(() => void refreshSwitches(), SWITCHES_EVERY_MS).unref();
}
