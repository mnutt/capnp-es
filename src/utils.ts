// Direct ESM exports let bundlers retain just the generated accessors' helpers.
export * from "./serialization/pointers/utils";

export function schemaIds(typeId: bigint) {
  const id = typeId.toString(16);
  return { id, typeId, typeIdHex: id };
}
