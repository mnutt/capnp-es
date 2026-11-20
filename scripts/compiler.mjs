import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

// Keep source imports independent of the published package name.
const jiti = createJiti(import.meta.url, {
  alias: {
    "capnp-es": fileURLToPath(new URL("../src/index.ts", import.meta.url)),
  },
});

await jiti.import("../src/compiler/capnpc-js.ts");
