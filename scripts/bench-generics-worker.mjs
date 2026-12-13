// One operation per fresh process, so variants never share hot call sites.
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const [bundle, action, variant] = process.argv.slice(2);
const { Message, ConcreteResult, InstallationState, Installer$Client, Result } =
  await import(pathToFileURL(bundle).href);
// The control deliberately executes exactly the same code as the concrete case.
const Ctor =
  variant === "specialized"
    ? Installer$Client.methods[1].ResultsClass
    : ConcreteResult;
const message = new Message();
const root = message.initRoot(Ctor);
root._initValue().ready = true;
const erased = new Result(root.segment, root.byteOffset);
const iterations = action === "allocate" ? 20_000 : 300_000;
const sampleCount = 15;
let sink = 0;
let operation;
switch (action) {
  case "read": {
    operation = () => Number(root.value.ready);
    break;
  }
  case "write": {
    operation = () => {
      root.value.ready = true;
      return 1;
    };
    break;
  }
  case "allocate": {
    operation = () => {
      const result = new Message().initRoot(Ctor);
      result._initValue().ready = true;
      return Number(result.value.ready);
    };
    break;
  }
  case "manual": {
    operation = () => {
      const pointer = erased.value;
      return Number(
        new InstallationState(
          pointer.segment,
          pointer.byteOffset,
          pointer._capnp.depthLimit,
        ).ready,
      );
    };
    break;
  }
  default: {
    throw new Error(`Unknown operation: ${action}`);
  }
}
function measure() {
  message._capnp.traversalLimit = Number.MAX_SAFE_INTEGER;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) sink += operation();
  return ((performance.now() - start) * 1e6) / iterations;
}
for (let i = 0; i < 5; i++) measure();
const samplesNs = Array.from({ length: sampleCount }, measure);
const sorted = samplesNs.toSorted((a, b) => a - b);
console.log(
  JSON.stringify({
    action,
    variant,
    iterations,
    sampleCount,
    samplesNs,
    medianNs: sorted[7],
    p10Ns: sorted[1],
    p90Ns: sorted[13],
    sink,
  }),
);
