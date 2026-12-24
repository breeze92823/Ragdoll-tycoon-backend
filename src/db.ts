import { MongoClient, type Collection } from "mongodb";

// Bloxity hosting injects MONGODB_URI per game and channel. Without it (local dev) nothing is
// stored and everything else works.
export interface PlayerDoc {
  _id: string; // Bloxity user id
  username?: string;
  tutorialDone?: boolean;
  cash?: number;
  kills?: number;
  goal?: number;
  goalKills?: number;
  weapon?: string;
  baseLevel?: number;
  clones?: string[]; // owned clone types
  machines?: string[]; // clone type in each machine, "" = none
  cauldron?: boolean;
  playtime?: number;
  videoProgress?: number;
  settings?: Record<string, number | string | boolean>;
  updatedAt?: Date;
}

let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return console.warn("[db] MONGODB_URI not set: progress will not persist");
  try {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected");
  } catch (err) {
    console.warn("[db] connect failed: progress will not persist", err);
  }
}

export const getPlayers = () => players;

// Test-only.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
