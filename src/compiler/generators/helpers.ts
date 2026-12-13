import type { CodeGeneratorFileContext } from ".";
import * as schema from "../../capnp/schema";

export function createBigInt(value: bigint): string {
  let v = value.toString(16);
  let sign = "";
  if (v[0] === "-") {
    v = v.slice(1);
    sign = "-";
  }
  return `${sign}0x${v}n`;
}

/**
 * Extracts JSDoc comments from a Cap'n Proto source info as a formatted string.
 *
 * @param sourceInfo - The source info containing documentation comments
 * @returns Formatted JSDoc string or undefined if no documentation exists
 */
export function extractJSDocs(
  sourceInfo?: schema.Node_SourceInfo | schema.Node_SourceInfo_Member,
): string {
  const docComment = sourceInfo?.docComment;
  if (!docComment) {
    return "";
  }

  return (
    "/**\n" +
    docComment
      .toString()
      .split("\n")
      .map((l) => `* ${l}`)
      .join("\n") +
    "\n*/"
  );
}

export function schemaIdProperties(
  ctx: CodeGeneratorFileContext,
  id: bigint,
): string {
  if (ctx.standardBrowser) return `...$utils.schemaIds(${createBigInt(id)})`;
  const hex = id.toString(16);
  return `id: "${hex}", typeId: ${createBigInt(id)}, typeIdHex: "${hex}"`;
}

// Pipeline and resolved getters must reject the same invalid interface IDs,
// including for JavaScript callers without TypeScript's literal ID checks.
export function checkInterfaceArgument(
  id: bigint,
  name: string,
  method: string,
): string {
  return `if (type?.Client?.interfaceId !== ${createBigInt(id)}) throw new TypeError("Expected ${name} for ${method}");`;
}
