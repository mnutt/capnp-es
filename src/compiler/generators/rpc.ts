import type { FieldView, StructView } from "../schema-view";
import * as schema from "../../capnp/schema";
import { specializeStruct } from "../generics";
import { generateNode } from ".";
import type { CodeGeneratorFileContext } from ".";
import {
  compareCodeOrder,
  getFullClassName,
  getJsType,
  isLocalNode,
  lookupNode,
  lookupNodeSourceInfo,
} from "../node-util";
import { checkInterfaceArgument, createBigInt, extractJSDocs } from "./helpers";
import * as util from "../util";
import * as E from "../errors";
import { format } from "../../util";

/**
 * Generates TypeScript classes for a Cap'n Proto RPC interface.
 *
 * This function creates all the necessary classes for an RPC interface:
 * - Parameter and result structs for each method
 * - Client class for making RPC calls
 * - Server class for implementing the interface
 *
 * The generated code follows the Cap'n Proto RPC protocol specification,
 * creating type-safe client/server implementations.
 *
 * @param ctx - The code generator context
 * @param node - The interface node to generate classes for
 */
export function generateInterfaceClasses(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
): void {
  generateMethodStructs(ctx, node);
  generateClient(ctx, node);
  generateServer(ctx, node);
}

/**
 * Generates TypeScript structs for RPC method parameters and results.
 *
 * This function generates the necessary struct classes for each method in a Cap'n Proto
 * RPC interface:
 * - Parameter structs that hold method arguments
 * - Result struct that hold method return values
 * - Promise wrappers for result struct to handle async responses
 *
 * @param ctx - The code generator context
 * @param node - The interface node containing the methods
 */
export function generateMethodStructs(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
): void {
  for (const method of node.interface.methods) {
    const paramNode = specializeStruct(
      ctx,
      method.paramStructType,
      method.paramBrand,
    );
    const resultNode = specializeStruct(
      ctx,
      method.resultStructType,
      method.resultBrand,
    );
    const localParamNode = isLocalNode(ctx, paramNode);
    const localResultNode = isLocalNode(ctx, resultNode);

    if (
      localParamNode &&
      paramNode === lookupNode(ctx, method.paramStructType)
    ) {
      generateNode(ctx, lookupNode(ctx, method.paramStructType));
    }

    if (
      localResultNode &&
      resultNode === lookupNode(ctx, method.resultStructType)
    ) {
      generateNode(ctx, lookupNode(ctx, method.resultStructType));
    }

    generateResultPromise(ctx, resultNode, {
      pipelineFields: localResultNode || ctx.specializedNodes.has(resultNode),
    });
  }
}

/**
 * Generates a TypeScript server implementation for a Cap'n Proto RPC interface.
 *
 * Creates a server class and target interface that implement the RPC service:
 * - Generates method signatures for all interface methods
 * - Creates a target interface that users implement to handle RPC calls
 * - Builds a server class that bridges between the RPC runtime and user implementation
 *
 * @param ctx - The code generator context
 * @param node - The interface node to generate server code for
 */
export function generateServer(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
): void {
  const fullClassName = getFullClassName(node, ctx);
  const serverName = `${fullClassName}$Server`;
  const serverTargetName = `${serverName}$Target`;
  const clientName = `${fullClassName}$Client`;
  const superclasses = getInterfaceSuperclasses(ctx, node);

  const methodSignatures = node.interface.methods
    .map((method) => {
      const paramTypeName = getFullClassName(
        specializeStruct(ctx, method.paramStructType, method.paramBrand),
        ctx,
      );
      const resultTypeName = getFullClassName(
        specializeStruct(ctx, method.resultStructType, method.resultBrand),
        ctx,
      );
      return `${method.name}(params: ${paramTypeName}, results: ${resultTypeName}): $.MaybePromise<void | $.Init<${resultTypeName}>>;`;
    })
    .join("\n");

  const extendsClause =
    superclasses.length === 0
      ? ""
      : ` extends ${superclasses.map((node) => `${getFullClassName(node, ctx)}$Server$Target`).join(", ")}`;

  ctx.codeParts.push(`
  export interface ${serverTargetName}${extendsClause} {
    ${methodSignatures}
  }`);

  const members: string[] = [];

  members.push(`readonly target: ${serverTargetName};`);

  // Generate server constructor
  const codeServerMethods: string[] = [];

  for (const superclass of superclasses) {
    const superClientName = `${getFullClassName(superclass, ctx)}$Client`;
    codeServerMethods.push(
      `...(${superClientName}.methods as $.Method<$.Struct, $.Struct>[]).map((method) => ({
        ...method,
        impl: async (params: $.Struct, results: $.Struct) => {
          const targetMethod = target[method.methodName as keyof ${serverTargetName}] as unknown as (params: $.Struct, results: $.Struct) => $.MaybePromise<void | $.Init<$.Struct>>;
          const value = await targetMethod.call(target, params, results);
          if (value !== undefined) {
            $.applyInit(results, value);
          }
        }
      }))`,
    );
  }

  const ownMethodsTable =
    superclasses.length === 0
      ? `${clientName}.methods`
      : `${clientName}.ownMethods`;
  let index = 0;
  for (const method of node.interface.methods) {
    const paramsName = getFullClassName(
      specializeStruct(ctx, method.paramStructType, method.paramBrand),
      ctx,
    );
    const resultsName = getFullClassName(
      specializeStruct(ctx, method.resultStructType, method.resultBrand),
      ctx,
    );
    codeServerMethods.push(`{
        ...${ownMethodsTable}[${index}],
        impl: async (params: ${paramsName}, results: ${resultsName}) => {
          const value = await target.${method.name}(params, results);
          if (value !== undefined) {
            ${resultsName}._applyInit(results, value as $.Init<${resultsName}>);
          }
        }
      }`);

    index++;
  }

  members.push(`
      constructor(target: ${serverTargetName}) {
        super(target, [
          ${codeServerMethods.join(",\n")}
        ]);
        ${ctx.lazyRegistration ? `$.Registry.ensureRegistered(${clientName});` : ""}
        this.target = target;
      }
      client(): ${clientName} {
        return new ${clientName}(this);
      }
  `);

  ctx.codeParts.push(`
    export class ${serverName} extends $.Server {
      ${members.join("\n")}
    }
  `);
}

/**
 * Generates a TypeScript client class for a Cap'n Proto RPC interface.
 *
 * Creates a client class that provides type-safe method calls to a remote service:
 * - Generates method implementations for all interface methods
 * - Creates method metadata for the RPC runtime
 * - Handles parameter passing and promise resolution
 * - Registers the client class with the RPC registry
 *
 * @param ctx - The code generator context
 * @param node - The interface node to generate client code for
 */
export function generateClient(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
): void {
  const fullClassName = getFullClassName(node, ctx);
  const clientName = `${fullClassName}$Client`;
  const superclasses = getInterfaceSuperclasses(ctx, node);

  const members: string[] = [];

  // Add client property
  members.push(`
    client: $.Client;
    static readonly interfaceId${ctx.standardBrowser ? "" : ": bigint"} = ${createBigInt(node.id)};
    constructor(client: $.Client) {
      ${ctx.lazyRegistration ? `$.Registry.ensureRegistered(${clientName});` : ""}
      this.client = client;
    }
  `);

  if (ctx.lazyRegistration && superclasses.length > 0) {
    members.push(
      `static readonly $superclasses = [${superclasses.map((node) => getFullClassName(node, ctx) + "$Client").join(", ")}];`,
    );
  }

  const methods: string[] = [];
  const methodDefs: string[] = [];
  const methodDefTypes: string[] = [];
  const inheritedMethodNames = new Set<string>();

  for (const superclass of superclasses) {
    generateInheritedClientMethods(
      ctx,
      superclass,
      methods,
      inheritedMethodNames,
    );
  }

  const ownMethodsName = superclasses.length === 0 ? "methods" : "ownMethods";
  for (let index = 0; index < node.interface.methods.length; index++) {
    generateClientMethod(
      ctx,
      node,
      clientName,
      methods,
      methodDefs,
      methodDefTypes,
      index,
      ownMethodsName,
    );
  }

  // TypeScript can discard a leading purity comment after erasing a
  // multiline tuple annotation. Anchor it inside the initializer instead.
  const table = ctx.pureInitializer(`[
      ${methodDefs.join(",\n")}
    ]`);
  members.push(`
    static readonly ${ownMethodsName}: [
      ${methodDefTypes.join(",\n")}
    ] = ${ctx.standardBrowser ? `(${table})` : table};
    ${
      superclasses.length === 0
        ? ""
        : `static readonly methods: $.Method<$.Struct, $.Struct>[] = ${ctx.pureInitializer(`[
      ${superclasses.map((node) => `...${getFullClassName(node, ctx)}$Client.methods`).join(",\n")},
      ...${clientName}.ownMethods
    ]`)};`
    }
    ${methods.join("\n")}
    `);

  ctx.codeParts.push(`
    export class ${clientName} {
      ${members.join("\n")}
    }
    ${ctx.lazyRegistration ? "" : `$.Registry.register(${clientName}.interfaceId, ${clientName});`}
  `);
}

function getInterfaceSuperclasses(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
): schema.Node[] {
  return node.interface.superclasses
    .toArray()
    .map((superclass) => lookupNode(ctx, superclass.id));
}

function generateInheritedClientMethods(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
  methodsCode: string[],
  seenNames = new Set<string>(),
): void {
  const superClientName = `${getFullClassName(node, ctx)}$Client`;
  for (const method of collectInterfaceMethods(ctx, node)) {
    if (seenNames.has(method.name)) {
      continue;
    }

    seenNames.add(method.name);
    methodsCode.push(`
      ${method.name}(
        ...args: Parameters<${superClientName}["${method.name}"]>
      ): ReturnType<${superClientName}["${method.name}"]> {
        return ${superClientName}.prototype.${method.name}.apply(this, args);
      }
    `);
  }
}

function collectInterfaceMethods(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
  methods: schema.Method[] = [],
  seenNodes = new Set<bigint>(),
): schema.Method[] {
  if (seenNodes.has(node.id)) {
    return methods;
  }

  seenNodes.add(node.id);
  for (const superclass of getInterfaceSuperclasses(ctx, node)) {
    collectInterfaceMethods(ctx, superclass, methods, seenNodes);
  }
  methods.push(...node.interface.methods.toArray().sort(compareCodeOrder));
  return methods;
}

/**
 * Generates a TypeScript Promise wrapper class for Cap'n Proto RPC method results.
 *
 * Creates a Promise class that handles asynchronous RPC results:
 * - Manages pipelined method calls on promised results
 * - Provides type-safe access to interface capabilities
 * - Handles promise resolution for final results
 *
 * @param ctx - The code generator context
 * @param node - The result struct node to generate promise wrapper for
 */
export function generateResultPromise(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  options: { readonly pipelineFields?: boolean } = {},
): void {
  const nodeId = getFullClassName(node, ctx);

  if (ctx.generatedResultsPromiseIds.has(nodeId)) {
    return;
  }

  ctx.generatedResultsPromiseIds.add(nodeId);

  const resultsClassName = getFullClassName(node, ctx);
  const fullClassName = `${resultsClassName}$Promise`;

  const members: string[] = [];

  members.push(`
    pipeline: $.Pipeline<${resultsClassName}, $.Struct, ${resultsClassName}>;
    constructor(pipeline: $.Pipeline<${resultsClassName}, $.Struct, ${resultsClassName}>) {
      this.pipeline = pipeline;
    }
  `);

  const { struct } = node;
  const fields =
    options.pipelineFields === false
      ? []
      : struct.fields.toArray().sort(compareCodeOrder);

  const generatePromiseFieldMethod = (field: FieldView) => {
    if (field._isGroup) return;
    if (!field._isSlot) {
      throw new Error(format(E.GEN_UNKNOWN_STRUCT_FIELD, field.which()));
    }
    const { slot } = field;
    if (slot.type.which() !== schema.Type.INTERFACE) return;

    const name = getJsType(ctx, slot.type, false);
    const method = `get${util.c2t(field.name)}`;
    const lazy = ctx.isLazyInterface(slot.type.interface.typeId);
    const parameter = lazy ? `type: typeof ${name}` : "";
    const client = lazy ? "type.Client" : `${name}$Client`;
    const type = lazy ? "type" : name;
    members.push(`
      ${method}(${parameter}): ${name}$Client {
        ${lazy ? checkInterfaceArgument(slot.type.interface.typeId, name, method) : ""}
        return new ${client}(this.pipeline.getPipeline(${type}, ${slot.offset}).client());
      }
    `);
  };

  for (const field of fields) {
    generatePromiseFieldMethod(field);
  }

  members.push(`
    async promise(): Promise<${resultsClassName}> {
      return await this.pipeline.struct();
    }
    then<TResult1 = ${resultsClassName}, TResult2 = never>(
      onfulfilled?: ((value: ${resultsClassName}) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
    ): Promise<TResult1 | TResult2> {
      return this.promise().then(onfulfilled, onrejected);
    }
    catch<TResult = never>(
      onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null
    ): Promise<${resultsClassName} | TResult> {
      return this.promise().catch(onrejected);
    }
    finally(onfinally?: (() => void) | null): Promise<${resultsClassName}> {
      return this.promise().finally(onfinally ?? undefined);
    }
  `);

  ctx.codeParts.push(`
    export class ${fullClassName} {
      ${members.join("\n")}
    }
  `);
}

/**
 * Generates a client method implementation for a Cap'n Proto RPC interface.
 *
 * Creates the method definition, type declaration, and implementation code for a single
 * RPC method in the client class. The generated code includes:
 * - Method type definition for TypeScript
 * - Method metadata for the RPC runtime
 * - Client-side implementation that handles parameter passing and promise resolution
 *
 * @param ctx - The code generator context
 * @param node - The interface node containing the method
 * @param clientName - Name of the client class being generated
 * @param methodsCode - Array to append method implementations to
 * @param methodDefs - Array to append method definitions to
 * @param methodDefTypes - Array to append method type declarations to
 * @param index - Index of this method in the interface's method list
 */
export function generateClientMethod(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
  clientName: string,
  methodsCode: string[],
  methodDefs: string[],
  methodDefTypes: string[],
  index: number,
  methodArrayName = "methods",
): void {
  const method = node.interface.methods[index];
  const { name } = method;

  const paramTypeName = getFullClassName(
    specializeStruct(ctx, method.paramStructType, method.paramBrand),
    ctx,
  );
  const resultTypeName = getFullClassName(
    specializeStruct(ctx, method.resultStructType, method.resultBrand),
    ctx,
  );

  // Add method type to methodDefTypes
  methodDefTypes.push(`$.Method<${paramTypeName}, ${resultTypeName}>`);

  // Add method definition to methodDefs
  methodDefs.push(`{
    ParamsClass: ${paramTypeName},
    ResultsClass: ${resultTypeName},
    interfaceId: ${clientName}.interfaceId,
    methodId: ${index},
    interfaceName: "${node.displayName}",
    methodName: "${method.name}",
    paramFields: ${paramTypeName}._capnp.fields,
    resultFields: ${resultTypeName}._capnp.fields
  }`);

  const docComment = extractJSDocs(
    lookupNodeSourceInfo(ctx, node)?.members.at(index),
  );

  // Add method implementation to members
  methodsCode.push(`
    ${docComment}
    ${name}(): ${resultTypeName}$Promise;
    ${name}(params: $.Init<${paramTypeName}>): ${resultTypeName}$Promise;
    ${name}(paramsFunc: (params: ${paramTypeName}) => void): ${resultTypeName}$Promise;
    ${name}(params?: $.Initializer<${paramTypeName}>): ${resultTypeName}$Promise;
    ${name}(params?: $.Initializer<${paramTypeName}>): ${resultTypeName}$Promise {
      const answer = this.client.call({
        method: ${clientName}.${methodArrayName}[${index}],
        paramsFunc: params === undefined
          ? undefined
          : typeof params === "function"
            ? params as (target: ${paramTypeName}) => void
            : (target: ${paramTypeName}) => ${paramTypeName}._applyInit(target, params)
      });
      const pipeline = new $.Pipeline(${resultTypeName}, answer);
      return new ${resultTypeName}$Promise(pipeline);
    }
  `);
}
