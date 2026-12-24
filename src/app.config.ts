import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { BattleRoom } from "./rooms/BattleRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";

const server = defineServer({
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    ragdoll: defineRoom(BattleRoom),
  },

  express: (app) => {
    // Bloxity injects CLIENT_ORIGIN; the wildcard is for local dev.
    app.use(cors({ origin: process.env.CLIENT_ORIGIN || "*" }));
    // Probed by Bloxity hosting.
    app.get("/health", (_req, res) => {
      res.sendStatus(200);
    });
    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  },
});

export default server;
