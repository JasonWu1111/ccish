import { launch } from "./launch.ts";

/** The `ccish` command: `launch` checks the Node.js version before loading `cli`. */
await launch(new URL("./cli.js", import.meta.url));
