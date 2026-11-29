import { defineConfig } from "tsup";

export default defineConfig([
  {
    // `ccish` is the command: it checks the Node.js version before loading `cli`, which older versions cannot parse.
    entry: { cli: "src/cli/main.ts", ccish: "src/cli/launcher.ts" },
    format: ["esm"],
    platform: "node",
    target: "node22",
    clean: true,
    banner: { js: "#!/usr/bin/env node" },
  },
  {
    // The library entries `ccish`, `ccish/testing` and `ccish/launch`; rollup.dts.config.mjs bundles their type
    // declarations. `ccish/launch` must stay loadable by old Node.js versions: it imports only Node's own modules.
    entry: { index: "src/index.ts", testing: "src/testing/index.ts", launch: "src/cli/launch.ts" },
    format: ["esm"],
    platform: "node",
    target: "node22",
  },
]);
