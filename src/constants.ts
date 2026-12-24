// Players per room: one per base. The deploy workflow reads this line to send roomSize.
export const ROOM_MAX_CLIENTS = 5;

export const SNAPSHOT_EVERY = 3; // simulation steps (60 Hz) per snapshot: 20 Hz
export const SAVE_EVERY_MS = 30_000;
export const REPORT_EVERY_MS = 60_000;
export const RESUME_MS = 5 * 60_000; // a dropped player can pick up where they were for this long
export const PRIVATE_EMPTY_MS = 30_000; // an invite room waits this long for its host's friends
export const NAME_MAX = 24;
export const AVATAR_MAX_LEN = 3000;
export const MAX_PAYLOAD_BYTES = 16 * 1024;
export const VIDEO_ITEM = { id: "cash-stash", videos: 3, cash: 500 };
export const GAME_SLUG = process.env.BLOXITY_GAME_SLUG || "ragdoll-tycoon";
