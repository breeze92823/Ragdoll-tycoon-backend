import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { installRoomReporter } from "./bloxity.js";
import { connectDb } from "./db.js";

// Connects before rooms accept players; never throws.
await connectDb();

// Listens on PORT (or 2567).
await listen(app);
installRoomReporter();
