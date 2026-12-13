import { defineBuildConfig } from "unbuild";
import { fileURLToPath } from "node:url";
export default defineBuildConfig({
  declaration: true,
  entries: [
    "./src/index.ts",
    "./src/utils.ts",
    "./src/compiler/index.ts",
    "./src/node/index.ts",
    "./src/compiler/capnpc-js.ts",
    "./src/compiler/capnpc-dts.ts",
    "./src/compiler/capnpc-ts.ts",
    "./src/debug/index.ts",
    ...["persistent", "rpc-twoparty", "rpc", "schema", "stream", "ts"].map(
      (n) => `./src/capnp/${n}.ts`,
    ),
  ],
  alias: {
    "capnp-es": fileURLToPath(new URL("src/index.ts", import.meta.url)),
  },
  hooks: {
    "rollup:options"(_ctx, rollupOptions) {
      rollupOptions.external = ["typescript"];
    },
  },
});
