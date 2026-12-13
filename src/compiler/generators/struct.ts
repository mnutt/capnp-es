import type { FieldView, StructView, TypeView } from "../schema-view";
import { resolveGroup } from "../generics";
import * as schema from "../../capnp/schema";
import {
  getDisplayNamePrefix,
  getFullClassName,
  lookupNode,
  getUnnamedUnionFields,
  compareCodeOrder,
  needsConcreteListClass,
  lookupNodeSourceInfo,
  getJsType,
  getConcreteListType,
} from "../node-util";
import * as util from "../util";
import { generateEnumNode } from "./enum";
import type { CodeGeneratorFileContext } from ".";
import {
  checkInterfaceArgument,
  createBigInt,
  schemaIdProperties,
  extractJSDocs,
} from "./helpers";
import { Primitives, ConcreteListType } from "../constants";
import * as E from "../errors";
import {
  testWhich,
  getUint16,
  getPointer,
} from "../../serialization/pointers/struct.utils";
import * as capnp from "../..";
import { format, pad } from "../../util";

type TypeCodegenKind =
  | "anyPointer"
  | "bool"
  | "data"
  | "enum"
  | "float32"
  | "float64"
  | "int16"
  | "int32"
  | "int64"
  | "int8"
  | "interface"
  | "list"
  | "struct"
  | "text"
  | "uint16"
  | "uint32"
  | "uint64"
  | "uint8"
  | "void";

type TypeFieldKind =
  | "anyPointer"
  | "data"
  | "interface"
  | "list"
  | "primitive"
  | "struct"
  | "text"
  | "void";

type TypeDefaultKind = "bool" | "numeric" | "pointer" | "text" | "unsupported";

type TypeApplyInitKind =
  | "anyPointer"
  | "data"
  | "list"
  | "simple"
  | "struct"
  | "void";

interface TypeCodegenInfo {
  readonly which: schema.Type_Which;
  readonly kind: TypeCodegenKind;
  readonly fieldKind: TypeFieldKind;
  readonly defaultKind: TypeDefaultKind;
  readonly applyInitKind: TypeApplyInitKind;
}

function getTypeInfo(type: TypeView): TypeCodegenInfo {
  return getTypeInfoFromWhich(type.which());
}

function getTypeInfoFromWhich(which: schema.Type_Which): TypeCodegenInfo {
  switch (which) {
    case schema.Type.ANY_POINTER: {
      return {
        which,
        kind: "anyPointer",
        fieldKind: "anyPointer",
        defaultKind: "pointer",
        applyInitKind: "anyPointer",
      };
    }
    case schema.Type.BOOL: {
      return {
        which,
        kind: "bool",
        fieldKind: "primitive",
        defaultKind: "bool",
        applyInitKind: "simple",
      };
    }
    case schema.Type.DATA: {
      return {
        which,
        kind: "data",
        fieldKind: "data",
        defaultKind: "pointer",
        applyInitKind: "data",
      };
    }
    case schema.Type.ENUM: {
      return {
        which,
        kind: "enum",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.FLOAT32: {
      return {
        which,
        kind: "float32",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.FLOAT64: {
      return {
        which,
        kind: "float64",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.INT16: {
      return {
        which,
        kind: "int16",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.INT32: {
      return {
        which,
        kind: "int32",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.INT64: {
      return {
        which,
        kind: "int64",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.INT8: {
      return {
        which,
        kind: "int8",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.INTERFACE: {
      return {
        which,
        kind: "interface",
        fieldKind: "interface",
        defaultKind: "pointer",
        applyInitKind: "simple",
      };
    }
    case schema.Type.LIST: {
      return {
        which,
        kind: "list",
        fieldKind: "list",
        defaultKind: "pointer",
        applyInitKind: "list",
      };
    }
    case schema.Type.STRUCT: {
      return {
        which,
        kind: "struct",
        fieldKind: "struct",
        defaultKind: "pointer",
        applyInitKind: "struct",
      };
    }
    case schema.Type.TEXT: {
      return {
        which,
        kind: "text",
        fieldKind: "text",
        defaultKind: "text",
        applyInitKind: "simple",
      };
    }
    case schema.Type.UINT16: {
      return {
        which,
        kind: "uint16",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.UINT32: {
      return {
        which,
        kind: "uint32",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.UINT64: {
      return {
        which,
        kind: "uint64",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.UINT8: {
      return {
        which,
        kind: "uint8",
        fieldKind: "primitive",
        defaultKind: "numeric",
        applyInitKind: "simple",
      };
    }
    case schema.Type.VOID: {
      return {
        which,
        kind: "void",
        fieldKind: "void",
        defaultKind: "unsupported",
        applyInitKind: "void",
      };
    }
    default: {
      throw new Error(format(E.GEN_UNKNOWN_TYPE, which));
    }
  }
}

/**
 * Generates TypeScript class definition for a Cap'n Proto struct.
 * Creates class members, properties, methods and nested type definitions.
 *
 * @param ctx - The file context containing schema information and output statements
 * @param node - The schema node to generate code for
 *
 * @remarks
 * - Generates enum definitions for unnamed unions if present
 * - Creates static properties for constants and nested types
 * - Generates getter/setter methods for all fields
 * - Preserves documentation comments from schema
 */
export function generateStructNode(
  ctx: CodeGeneratorFileContext,
  node: StructView,
): void {
  const displayNamePrefix = getDisplayNamePrefix(node);
  const fullClassName = getFullClassName(node, ctx);
  const nestedNodes = node.nestedNodes
    .filter(({ id }) => ctx.nodeById.has(id))
    .map(({ id }) => lookupNode(ctx, id))
    .filter((node) => !node._isConst && !node._isAnnotation);
  const nodeId = node.id;
  const unionFields = getUnnamedUnionFields(node);

  const { struct } = node;
  const { dataWordCount, discriminantCount, discriminantOffset, pointerCount } =
    struct;
  const dataByteLength = dataWordCount * 8;
  const fields = struct.fields.toArray();

  // List of field indexes in code order
  const fieldIndexInCodeOrder = fields
    .map(({ codeOrder }, fieldIndex) => ({ fieldIndex, codeOrder }))
    .sort(compareCodeOrder)
    .map(({ fieldIndex }) => fieldIndex);

  const concreteLists = fields
    .filter((field) => needsConcreteListClass(field))
    .sort(compareCodeOrder);
  const consts = ctx.nodes.filter(
    (node) => node.scopeId === nodeId && node._isConst,
  );
  const hasUnnamedUnion = discriminantCount !== 0;

  if (hasUnnamedUnion) {
    generateEnumNode(ctx, fullClassName + "_Which", node, unionFields);
  }

  const members: string[] = [];

  // static readonly CONSTANT = 'foo';
  members.push(
    ...consts.map((node) => {
      const name = util.c2s(getDisplayNamePrefix(node));
      const value = createValue(node.const.value, ctx);
      return `static readonly ${name} = ${value}`;
    }),
    ...unionFields
      .sort(compareCodeOrder)
      .map((field) => createUnionConstProperty(fullClassName, field, ctx)),
    ...nestedNodes.map((nested) => {
      if (ctx.specializedNodes.has(node)) {
        ctx.referencedTypes.add(nested.id);
        return `static get ${util.c2t(getDisplayNamePrefix(nested))}() { return ${getFullClassName(nested, ctx)}; }`;
      }
      return createNestedNodeProperty(nested, ctx);
    }),
  );

  const defaultValues: string[] = [];
  for (const index of fieldIndexInCodeOrder) {
    const field = fields[index];
    if (
      field._isSlot &&
      field.slot.hadExplicitDefault &&
      getTypeInfo(field.slot.type).kind !== "void"
    ) {
      defaultValues.push(generateDefaultValue(field));
    }
  }

  members.push(
    `
      static readonly _capnp = ${ctx.pureInitializer(`{
        displayName: "${displayNamePrefix}",
        ${schemaIdProperties(ctx, nodeId)},
        size: new $.ObjectSize(${dataByteLength}, ${pointerCount}),
        fields: [
          ${fieldIndexInCodeOrder.map((index) => createFieldMetadata(ctx, node, fields[index], index)).join(",\n")}
        ] as const,
        ${defaultValues.join(",")}
      }`)}`,
    ...concreteLists.map((field) => createConcreteListProperty(ctx, field)),
    createApplyInitMethod(
      ctx,
      node,
      fullClassName,
      fieldIndexInCodeOrder.map((index) => fields[index]),
    ),
  );

  for (const index of fieldIndexInCodeOrder) {
    const field = fields[index];
    generateStructFieldMethods(ctx, members, node, field, index);
  }

  // toString(): string { return 'MyStruct_' + super.toString(); }
  members.push(
    `toString(): string { return "${fullClassName}_" + super.toString(); }`,
  );

  if (hasUnnamedUnion) {
    members.push(`
      which(): ${fullClassName}_Which {
        return ${ctx.utils}.getUint16(${discriminantOffset * 2}, this) as ${fullClassName}_Which;
      }
    `);
    members.push(createUnionHelpers(ctx, node, unionFields, fullClassName));
  }

  const docComment = extractJSDocs(lookupNodeSourceInfo(ctx, node));

  const classCode = `
  ${docComment}
  export class ${fullClassName} extends $.Struct {
    ${members.join("\n")}
  }`;

  ctx.codeParts.push(classCode);

  if (ctx.standardBrowser) return;

  // Write out the concrete list type initializer after all the class definitions. It can't be initialized within the
  // class's static initializer because the nested type might not be defined yet.
  // FIXME: This might be solvable with topological sorting?
  ctx.concreteLists.push(
    ...concreteLists.map((field): [string, FieldView] => [
      fullClassName,
      field,
    ]),
  );
} /**
 * Generates TypeScript code for struct field methods.
 *
 * This function creates accessor methods and properties for a Cap'n Proto struct field:
 * - Getters and setters for the field value
 * - Adoption and disowning methods for pointer fields
 * - Initialization methods for lists and structs
 * - Union discriminant handling for fields in unnamed unions
 *
 * @param ctx - The code generator context
 * @param members - Array of code parts to append the generated methods to
 * @param node - The struct node containing the field
 * @param field - The field to generate methods for
 * @param fieldIndex - Index of the field in the struct's field list (for documentation lookup)
 */

export function generateStructFieldMethods(
  ctx: CodeGeneratorFileContext,
  members: string[],
  node: StructView,
  field: FieldView,
  fieldIndex: number,
): void {
  let jsType: string;
  let typeInfo: TypeCodegenInfo | undefined;

  if (field._isSlot) {
    const slotType = field.slot.type;
    jsType = getJsType(ctx, slotType, false);
    typeInfo = getTypeInfo(slotType);
  } else if (field._isGroup) {
    jsType = getFullClassName(resolveGroup(ctx, node, field), ctx);
  } else {
    throw new Error(format(E.GEN_UNKNOWN_STRUCT_FIELD, field.which()));
  }

  const fieldKind = typeInfo?.fieldKind ?? "group";
  const isInterface = typeInfo?.kind === "interface";
  let lazyType: string | undefined;
  let clientCtor: string | undefined;
  if (isInterface) {
    const id = field.slot.type.interface.typeId;
    if (ctx.isLazyInterface(id)) lazyType = jsType;
    clientCtor = lazyType
      ? `($.getRegisteredClient<typeof ${jsType}$Client>(${createBigInt(id)}, "${jsType}"))`
      : `${jsType}$Client`;
    jsType = `${jsType}$Client`;
  }

  const { discriminantOffset } = node.struct;
  const { name } = field;
  // `constructor` is not a valid accessor, use `$constructor` instead
  const accessorName = name === "constructor" ? "$constructor" : name;
  const capitalizedName = util.c2t(name);
  const { discriminantValue } = field;
  const fullClassName = getFullClassName(node, ctx);
  const hadExplicitDefault = field._isSlot && field.slot.hadExplicitDefault;
  const maybeDefaultArg = hadExplicitDefault
    ? `, ${fullClassName}._capnp.default${capitalizedName}`
    : "";
  const union = discriminantValue !== schema.Field.NO_DISCRIMINANT;
  const offset = field._isSlot ? field.slot.offset : 0;

  let adopt = false;
  let disown = false;
  let has = false;
  let init;
  let get;
  let set;

  switch (fieldKind) {
    case "anyPointer": {
      adopt = true;
      disown = true;
      has = true;
      get = `${ctx.utils}.getPointer(${offset}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.copyFrom(value, ${get})`;
      break;
    }

    case "primitive": {
      const primitive = Primitives[typeInfo!.which];
      const { byteLength, getter, setter } = primitive;
      // NOTE: For a BOOL type this is actually a bit offset; `byteLength` will be `1` in that case.
      const byteOffset = offset * byteLength;
      get = `${ctx.utils}.${getter}(${byteOffset}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.${setter}(${byteOffset}, value, this${maybeDefaultArg})`;
      if (typeInfo!.kind === "enum") {
        get = `${get} as ${jsType}`;
      }
      break;
    }

    case "data": {
      adopt = true;
      disown = true;
      has = true;
      get = `${ctx.utils}.getData(${offset}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.copyFrom(value, ${ctx.utils}.getPointer(${offset}, this))`;
      init = `${ctx.utils}.initData(${offset}, length, this)`;
      break;
    }

    case "interface": {
      get = `new ${clientCtor}(${ctx.utils}.getInterfaceClientOrNullAt(${offset}, this))`;
      set = `${ctx.utils}.setInterfacePointer(this.segment.message.addCap(value.client), ${ctx.utils}.getPointer(${offset}, this))`;
      break;
    }

    case "list": {
      const elementType = field.slot.type.list.elementType.which();
      const elementInfo = getTypeInfoFromWhich(elementType);
      let listClass = ConcreteListType[elementType];

      if (elementInfo.kind === "list" || elementInfo.kind === "struct") {
        listClass = `${fullClassName}._${capitalizedName}`;
      } else if (listClass === undefined) {
        throw new Error(
          format(E.GEN_UNSUPPORTED_LIST_ELEMENT_TYPE, elementType),
        );
      }

      adopt = true;
      disown = true;
      has = true;
      get = `${ctx.utils}.getList(${offset}, ${listClass}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.copyFrom(value, ${ctx.utils}.getPointer(${offset}, this))`;
      init = `${ctx.utils}.initList(${offset}, ${listClass}, length, this)`;
      if (elementInfo.kind === "enum") {
        get = `${get} as ${jsType}`;
        init = `${init} as ${jsType}`;
      }
      break;
    }

    case "struct": {
      adopt = true;
      disown = true;
      has = true;
      get = `${ctx.utils}.getStruct(${offset}, ${jsType}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.copyFrom(value, ${ctx.utils}.getPointer(${offset}, this))`;
      init = `${ctx.utils}.initStructAt(${offset}, ${jsType}, this)`;
      break;
    }

    case "text": {
      get = `${ctx.utils}.getText(${offset}, this${maybeDefaultArg})`;
      set = `${ctx.utils}.setText(${offset}, value, this)`;
      break;
    }

    case "void": {
      break;
    }

    case "group": {
      if (hadExplicitDefault) {
        throw new Error(format(E.GEN_EXPLICIT_DEFAULT_NON_PRIMITIVE, "group"));
      }
      get = `${ctx.utils}.getAs(${jsType}, this)`;
      init = get;
      break;
    }

    default: {
      // TODO Maybe this should be an error?
      break;
    }
  }

  if (adopt) {
    members.push(`
      _adopt${capitalizedName}(value: $.Orphan<${jsType}>): void {
        ${union ? `${ctx.utils}.setUint16(${discriminantOffset * 2}, ${discriminantValue}, this);` : ""}
        ${ctx.utils}.adopt(value, ${ctx.utils}.getPointer(${offset}, this));
      }
    `);
  }

  if (disown) {
    members.push(`
      _disown${capitalizedName}(): $.Orphan<${jsType}> {
        return ${ctx.utils}.disown(this.${name === "constructor" ? `$${name}` : name});
      }
    `);
  }

  if (get) {
    const docComment = extractJSDocs(
      lookupNodeSourceInfo(ctx, node)?.members.at(fieldIndex),
    );

    const checkUnion = union
      ? `${ctx.utils}.testWhich(${JSON.stringify(name)}, ${ctx.utils}.getUint16(${discriminantOffset * 2}, this), ${discriminantValue}, this);`
      : "";
    if (lazyType) {
      const getter = `get${capitalizedName}`;
      const method = node.struct.fields.toArray().some((f) => f.name === getter)
        ? `$${getter}`
        : getter;
      members.push(`
        ${method}(type: typeof ${lazyType}): ${jsType} {
          ${checkInterfaceArgument(field.slot.type.interface.typeId, lazyType, method)}
          ${checkUnion}
          return new type.Client(${ctx.utils}.getInterfaceClientOrNullAt(${offset}, this));
        }
      `);
    }
    members.push(`
      ${docComment}
      get ${accessorName}(): ${jsType} {
        ${checkUnion}
        return ${get};
      }
    `);
  }

  if (has) {
    members.push(`
      _has${capitalizedName}(): boolean {
        return !${ctx.utils}.isNull(${ctx.utils}.getPointer(${offset}, this));
      }
    `);
  }

  if (isInterface) {
    members.push(`
      get ${accessorName}OrNull(): ${jsType} | null {
        const client = $.Interface.fromPointer(${ctx.utils}.getPointer(${offset}, this))?.getClient() ?? null;
        return client === null ? null : new ${clientCtor}(client);
      }
      set ${accessorName}OrNull(value: ${jsType} | null) {
        if (value === null) {
          ${ctx.utils}.erase(${ctx.utils}.getPointer(${offset}, this));
        } else {
          this.${accessorName} = value;
        }
      }
    `);
  }

  if (init) {
    const params =
      fieldKind === "data" || fieldKind === "list" ? `length: number` : "";
    members.push(`
      _init${capitalizedName}(${params}): ${jsType} {
        ${union ? `${ctx.utils}.setUint16(${discriminantOffset * 2}, ${discriminantValue}, this);` : ""}
        return ${init};
      }
    `);
  }

  if (union) {
    members.push(`
      get _is${capitalizedName}(): boolean {
        return ${ctx.utils}.getUint16(${discriminantOffset * 2}, this) === ${discriminantValue};
      }
    `);
  }

  if (set || union) {
    const param = set ? `value: ${jsType}` : `_: true`;
    members.push(`
      set ${accessorName}(${param}) {
        ${union ? `${ctx.utils}.setUint16(${discriminantOffset * 2}, ${discriminantValue}, this);` : ""}
        ${set ? `${set};` : ""}
      }
    `);
  }
}
/**
 * Generates a string representation of a default value expression for a Cap'n Proto field.
 *
 * This function handles different field types and their default value representations:
 * - Pointers (ANY_POINTER, DATA, LIST, STRUCT, INTERFACE)
 * - Text fields
 * - Boolean fields (with bit offset)
 * - Numeric types (ENUM, FLOAT32/64, INT8/16/32/64, UINT8/16/32/64)
 *
 * @param field - The Cap'n Proto field definition containing type and default value information
 * @returns A string containing the default value expression
 * @throws {Error} If the field type is not supported for default values
 */

export function generateDefaultValue(field: FieldView): string {
  const { name, slot } = field;
  const typeInfo = getTypeInfo(slot.type);
  const primitive = Primitives[typeInfo.which];
  let initializer: string;

  switch (typeInfo.defaultKind) {
    case "pointer": {
      initializer = createValue(slot.defaultValue);
      break;
    }

    case "text": {
      initializer = JSON.stringify(slot.defaultValue.text);
      break;
    }

    case "bool": {
      const value = createValue(slot.defaultValue);
      const bitOffset = slot.offset % 8;
      initializer = `$.${primitive.mask}(${value}, ${bitOffset})`;
      break;
    }

    case "numeric": {
      const value = createValue(slot.defaultValue);
      initializer = `$.${primitive.mask}(${value})`;

      break;
    }

    default: {
      throw new Error(
        format(
          E.GEN_UNKNOWN_DEFAULT,
          typeInfo.which /* s.Type_Which[typeInfo.which] */,
        ),
      );
    }
  }

  return `default${util.c2t(name)}: ${initializer}`;
}

export function createConcreteListProperty(
  ctx: CodeGeneratorFileContext,
  field: FieldView,
): string {
  const name = `_${util.c2t(field.name)}`;
  const type = getJsType(ctx, field.slot.type, true);
  if (ctx.standardBrowser) {
    // Resolve forward and recursive references on first use. Keep the public
    // list constructor writable and stable without a module-level assignment.
    const init = getConcreteListType(ctx, field.slot.type);
    return `private static $${name}?: ${type};
      static get ${name}(): ${type} { return this.$${name} ??= ${init}; }
      static set ${name}(value: ${type}) { this.$${name} = value; }`;
  }
  return `static ${name}: ${type};`;
}

export function createUnionConstProperty(
  fullClassName: string,
  field: FieldView,
  ctx: CodeGeneratorFileContext,
): string {
  const name = util.c2s(field.name);
  const initializer = ctx.standardBrowser
    ? field.discriminantValue
    : `${fullClassName}_Which.${name}`;

  return `static readonly ${name} = ${initializer};`;
}

function createApplyInitMethod(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  fullClassName: string,
  fields: FieldView[],
): string {
  const body = fields
    .map((field) => createApplyInitField(ctx, node, field))
    .filter(Boolean)
    .join("\n");

  return `
    static _applyInit(target: ${fullClassName}, value: $.Init<${fullClassName}>): void {
      const init = value;
      ${body}
    }
  `;
}

function createApplyInitField(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  field: FieldView,
): string {
  const initName = `_init${util.c2t(field.name)}`;
  const accessorName =
    field.name === "constructor" ? "$constructor" : field.name;
  const valueKey = JSON.stringify(accessorName);
  const rawValueRef = `init[${valueKey}]`;
  const valueRef = "value";
  const discriminant =
    field.discriminantValue === schema.Field.NO_DISCRIMINANT
      ? ""
      : `target.${accessorName} = true;`;

  if (field._isGroup) {
    const groupClassName = getFullClassName(
      resolveGroup(ctx, node, field),
      ctx,
    );
    return `
    {
      const value = ${rawValueRef};
      if (${valueRef} !== undefined) {
        ${groupClassName}._applyInit(target.${initName}(), ${valueRef} as $.Init<${groupClassName}>);
      }
    }
    `;
  }

  if (!field._isSlot) {
    throw new Error(format(E.GEN_UNKNOWN_STRUCT_FIELD, field.which()));
  }

  const slotType = field.slot.type;
  const typeInfo = getTypeInfo(slotType);
  switch (typeInfo.applyInitKind) {
    case "void": {
      return `
      {
        const value = (init as { ${valueKey}?: true })[${valueKey}];
        if (${valueRef} !== undefined) {
          ${discriminant}
        }
      }
      `;
    }

    case "data": {
      return `
      {
        const value = ${rawValueRef};
        if (${valueRef} !== undefined) {
          if (${valueRef} instanceof $.Data) {
            target.${accessorName} = ${valueRef};
          } else {
            const bytes = $.dataBytes(${valueRef});
            target.${initName}(bytes.byteLength).copyBuffer(bytes);
          }
        }
      }
      `;
    }

    case "list": {
      return createApplyInitListField(
        ctx,
        field,
        accessorName,
        initName,
        valueRef,
        rawValueRef,
      );
    }

    case "struct": {
      const structClassName = getJsType(ctx, slotType, false);
      return `
      {
        const value = ${rawValueRef};
        if (${valueRef} !== undefined) {
          if (${valueRef} instanceof ${structClassName}) {
            target.${accessorName} = ${valueRef};
          } else {
            ${structClassName}._applyInit(target.${initName}(), ${valueRef} as $.Init<${structClassName}>);
          }
        }
      }
      `;
    }

    case "anyPointer": {
      return `
      {
        const value = ${rawValueRef};
        if (${valueRef} !== undefined) {
          target.${accessorName} = ${valueRef} as $.Pointer;
        }
      }
      `;
    }

    case "simple": {
      return `
      {
        const value = ${rawValueRef};
        if (${valueRef} !== undefined) {
          target.${accessorName} = ${valueRef};
        }
      }
      `;
    }

    default: {
      return "";
    }
  }
}

function createApplyInitListField(
  ctx: CodeGeneratorFileContext,
  field: FieldView,
  accessorName: string,
  initName: string,
  valueRef: string,
  rawValueRef: string,
): string {
  const elementType = field.slot.type.list.elementType;
  const listSet = createApplyInitListElement(ctx, elementType);

  return `
    {
      const value = ${rawValueRef};
    if (${valueRef} !== undefined) {
      if (${valueRef} instanceof $.List) {
        target.${accessorName} = ${valueRef} as typeof target.${accessorName};
      } else {
        const values = Array.isArray(${valueRef}) ? ${valueRef} : Array.from(${valueRef});
        const list = target.${initName}(values.length);
        for (let index = 0; index < values.length; index++) {
          const item = values[index];
          ${listSet}
        }
      }
    }
    }
  `;
}

function createApplyInitListElement(
  ctx: CodeGeneratorFileContext,
  elementType: TypeView,
): string {
  switch (getTypeInfo(elementType).applyInitKind) {
    case "struct": {
      const structClassName = getJsType(ctx, elementType, false);
      return `
        if (item instanceof ${structClassName}) {
          list.set(index, item);
        } else {
          ${structClassName}._applyInit(list.get(index), item as $.Init<${structClassName}>);
        }
      `;
    }

    case "data": {
      return `
        if (item instanceof $.Data) {
          list.set(index, item);
        } else {
          const bytes = $.dataBytes(item);
          $.initDataValue(list.get(index), bytes.byteLength).copyBuffer(bytes);
        }
      `;
    }

    case "list": {
      const nestedListSet = createApplyInitListElement(
        ctx,
        elementType.list.elementType,
      );
      return `
        if (item instanceof $.List) {
          list.set(index, item);
        } else {
          const nestedValues = Array.isArray(item) ? item : Array.from(item);
          const nested = list.get(index);
          $.initListValue(nested, nestedValues.length);
          for (let nestedIndex = 0; nestedIndex < nestedValues.length; nestedIndex++) {
            const item = nestedValues[nestedIndex];
            const index = nestedIndex;
            const list = nested;
            ${nestedListSet}
          }
        }
      `;
    }

    default: {
      return `list.set(index, item);`;
    }
  }
}

function createUnionHelpers(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  unionFields: FieldView[],
  fullClassName: string,
): string {
  const fields = [...unionFields].sort(compareCodeOrder);
  const valueType = fields
    .map((field) => {
      if (isSetOnlyUnionField(field)) {
        return `{ which: ${JSON.stringify(field.name)} }`;
      }
      return `{ which: ${JSON.stringify(field.name)}, value: ${getFieldValueTsType(ctx, node, field)} }`;
    })
    .join(" | ");
  const casesType = fields
    .map((field) => {
      const value = isVoidField(field)
        ? ""
        : `value: ${getFieldValueTsType(ctx, node, field)}`;
      return `${JSON.stringify(field.name)}?: (${value}) => R`;
    })
    .join(",\n");
  const setCases = fields
    .map((field) => {
      const accessorName =
        field.name === "constructor" ? "$constructor" : field.name;
      const assignment = isSetOnlyUnionField(field)
        ? `this.${accessorName} = true;`
        : `this.${accessorName} = value.value;`;
      return `case ${JSON.stringify(field.name)}: {
        ${assignment}
        return;
      }`;
    })
    .join("\n");
  const matchCases = fields
    .map((field) => {
      const accessorName =
        field.name === "constructor" ? "$constructor" : field.name;
      return `case ${field.discriminantValue}: {
        const callback = cases[${JSON.stringify(field.name)}];
        if (callback) {
          ${isVoidField(field) ? `return callback();` : `return callback(this.${accessorName});`}
        }
        break;
      }`;
    })
    .join("\n");

  return `
    _set(value: ${valueType}): void {
      switch (value.which) {
        ${setCases}
      }
    }
    _match<R>(cases: {
      ${casesType},
      _?: (which: ${fullClassName}_Which) => R
    }): R {
      const which = this.which();
      switch (which) {
        ${matchCases}
      }
      if (cases._) {
        return cases._(which);
      }
      throw new Error("Unhandled ${fullClassName} union case: " + which);
    }
  `;
}

function isVoidField(field: FieldView): boolean {
  return field._isSlot && getTypeInfo(field.slot.type).kind === "void";
}

function isSetOnlyUnionField(field: FieldView): boolean {
  return isVoidField(field) || field._isGroup;
}

function getFieldValueTsType(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  field: FieldView,
): string {
  if (field._isGroup) {
    return getFullClassName(resolveGroup(ctx, node, field), ctx);
  }

  if (!field._isSlot) {
    throw new Error(format(E.GEN_UNKNOWN_STRUCT_FIELD, field.which()));
  }

  const type = field.slot.type;
  const jsType = getJsType(ctx, type, false);
  return getTypeInfo(type).kind === "interface" ? `${jsType}$Client` : jsType;
}

function createFieldMetadata(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  field: FieldView,
  fieldIndex: number,
): string {
  const discriminant =
    field.discriminantValue === schema.Field.NO_DISCRIMINANT
      ? ""
      : `, discriminantValue: ${field.discriminantValue}`;
  const common = `name: ${JSON.stringify(field.name)}, codeOrder: ${field.codeOrder}, ordinal: ${getFieldOrdinal(field, fieldIndex)}${discriminant}`;

  if (field._isSlot) {
    return `{ ${common}, kind: "slot", offset: ${field.slot.offset}, type: ${createTypeMetadata(ctx, field.slot.type)} }`;
  }

  if (field._isGroup) {
    const groupNode = lookupNode(ctx, field.group.typeId);
    const groupType = createNodeTypeMetadata("group", groupNode);
    return `{ ${common}, kind: "group", type: ${groupType} }`;
  }

  throw new Error(format(E.GEN_UNKNOWN_STRUCT_FIELD, field.which()));
}

function getFieldOrdinal(field: FieldView, fallback: number): number {
  return field.ordinal.which() === schema.Field_Ordinal.EXPLICIT
    ? field.ordinal.explicit
    : fallback;
}

function createTypeMetadata(
  ctx: CodeGeneratorFileContext,
  type: TypeView,
): string {
  const typeInfo = getTypeInfo(type);
  switch (typeInfo.kind) {
    case "enum": {
      return createNodeTypeMetadata("enum", lookupNode(ctx, type.enum.typeId));
    }
    case "interface": {
      return createNodeTypeMetadata(
        "interface",
        lookupNode(ctx, type.interface.typeId),
      );
    }
    case "list": {
      return `{ kind: "list", elementType: ${createTypeMetadata(ctx, type.list.elementType)} }`;
    }
    case "struct": {
      return createNodeTypeMetadata(
        "struct",
        lookupNode(ctx, type.struct.typeId),
      );
    }
    default: {
      return `{ kind: "${typeInfo.kind}" }`;
    }
  }
}

function createNodeTypeMetadata(
  kind: "enum" | "group" | "interface" | "struct",
  node: StructView,
): string {
  const idHex = node.id.toString(16);
  return `{ kind: "${kind}", typeId: ${createBigInt(node.id)}, typeIdHex: "${idHex}", displayName: ${JSON.stringify(getDisplayNamePrefix(node))} }`;
}

export function createValue(
  value: schema.Value,
  ctx?: CodeGeneratorFileContext,
): string {
  let p: capnp.Pointer;

  switch (value.which()) {
    case schema.Value.BOOL: {
      return value.bool ? `true` : `false`;
    }

    case schema.Value.ENUM: {
      return String(value.enum);
    }

    case schema.Value.FLOAT32: {
      return String(value.float32);
    }

    case schema.Value.FLOAT64: {
      return String(value.float64);
    }

    case schema.Value.INT8: {
      return String(value.int8);
    }

    case schema.Value.INT16: {
      return String(value.int16);
    }

    case schema.Value.INT32: {
      return String(value.int32);
    }

    case schema.Value.INT64: {
      return createBigInt(value.int64);
    }

    case schema.Value.UINT8: {
      return String(value.uint8);
    }

    case schema.Value.UINT16: {
      return String(value.uint16);
    }

    case schema.Value.UINT32: {
      return String(value.uint32);
    }

    case schema.Value.UINT64: {
      return createBigInt(value.uint64);
    }

    case schema.Value.TEXT: {
      return JSON.stringify(value.text);
    }

    case schema.Value.VOID: {
      return "undefined";
    }

    case schema.Value.ANY_POINTER: {
      p = value.anyPointer;
      break;
    }

    case schema.Value.DATA: {
      p = value.data;
      break;
    }

    case schema.Value.LIST: {
      p = value.list;
      break;
    }

    case schema.Value.STRUCT: {
      p = value.struct;
      break;
    }

    case schema.Value.INTERFACE: {
      testWhich("interface", getUint16(0, value), 17, value);
      p = getPointer(0, value);
      break;
    }
    default: {
      throw new Error(format(E.GEN_SERIALIZE_UNKNOWN_VALUE, value.which()));
    }
  }

  const message = new capnp.Message();
  message.setRoot(p);

  const buf = new Uint8Array(message.toPackedArrayBuffer());

  const values: string[] = [];
  for (let i = 0; i < buf.byteLength; i++) {
    values.push(`0x${pad(buf[i].toString(16), 2)}`);
  }

  const pointer = `$.readRawPointer(new Uint8Array([${values.join(",")}]).buffer)`;
  return ctx ? ctx.pureInitializer(pointer) : pointer;
}

export function createNestedNodeProperty(
  node: schema.Node,
  ctx: CodeGeneratorFileContext,
): string {
  const name = getDisplayNamePrefix(node);
  const initializer = getFullClassName(node, ctx);
  return `static readonly ${name} = ${initializer};`;
}
