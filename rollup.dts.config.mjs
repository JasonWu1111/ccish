import { dts } from "rollup-plugin-dts";

// Type declarations of the library entries `ccish`, `ccish/testing` and `ccish/launch`, bundled into one file each.
const entry = (input, file) => ({
  input,
  output: { file, format: "es" },
  plugins: [dts({ tsconfig: "tsconfig.json", compilerOptions: { noEmit: false } })],
});

export default [
  entry("src/index.ts", "dist/index.d.ts"),
  entry("src/testing/index.ts", "dist/testing.d.ts"),
  entry("src/cli/launch.ts", "dist/launch.d.ts"),
];
