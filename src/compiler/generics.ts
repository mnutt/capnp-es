import { createHash } from "node:crypto";
import type * as schema from "../capnp/schema";
import {
  sequence,
  type BrandView,
  type TypeView,
  type FieldView,
  type StructView,
} from "./schema-view";
import type { CodeGeneratorFileContext } from "./generators";
import { generateStructNode } from "./generators/struct";
import {
  getFullClassName,
  getJsType,
  isLocalNode,
  lookupNode,
} from "./node-util";

type Bindings = ReadonlyMap<string, TypeView>;

function parameterKey(scope: bigint, index: number): string {
  return `${scope.toString(16)}:${index}`;
}

function resolveType(type: TypeView, bindings: Bindings): TypeView {
  if (type._isAnyPointer && type.anyPointer._isParameter) {
    const { scopeId, parameterIndex } = type.anyPointer.parameter;
    return bindings.get(parameterKey(scopeId, parameterIndex)) ?? type;
  }
  return {
    which: () => type.which(),
    _isAnyPointer: type._isAnyPointer,
    _isList: type._isList,
    _isStruct: type._isStruct,
    _isInterface: type._isInterface,
    _isEnum: type._isEnum,
    get anyPointer() {
      return type.anyPointer;
    },
    get enum() {
      return type.enum;
    },
    get list() {
      return { elementType: resolveType(type.list.elementType, bindings) };
    },
    get struct() {
      return {
        typeId: type.struct.typeId,
        brand: resolveBrand(type.struct.brand, bindings),
      };
    },
    get interface() {
      return {
        typeId: type.interface.typeId,
        brand: resolveBrand(type.interface.brand, bindings),
      };
    },
  };
}

function resolveBrand(brand: BrandView, bindings: Bindings): BrandView {
  return {
    scopes: sequence(
      brand.scopes.map((scope) => {
        if (scope._isInherit) {
          const prefix = `${scope.scopeId.toString(16)}:`;
          const indices = [...bindings.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => Number(key.slice(prefix.length)));
          const lastIndex = Math.max(-1, ...indices);
          if (lastIndex < 0) return scope;
          return {
            scopeId: scope.scopeId,
            _isInherit: false,
            _isBind: true,
            bind: sequence(
              Array.from({ length: lastIndex + 1 }, (_, i) => {
                const type = bindings.get(parameterKey(scope.scopeId, i));
                return { _isType: type !== undefined, type };
              }),
            ),
          };
        }
        return {
          scopeId: scope.scopeId,
          _isInherit: false,
          _isBind: true,
          bind: sequence(
            scope.bind.map((binding) => ({
              _isType: binding._isType,
              type:
                binding._isType && binding.type
                  ? resolveType(binding.type, bindings)
                  : undefined,
            })),
          ),
        };
      }),
    ),
  };
}

function typeKey(type: TypeView): string {
  if (type._isList) return `list(${typeKey(type.list.elementType)})`;
  if (type._isStruct)
    return `struct:${type.struct.typeId.toString(16)}(${brandKey(type.struct.brand)})`;
  if (type._isInterface)
    return `interface:${type.interface.typeId.toString(16)}(${brandKey(type.interface.brand)})`;
  if (type._isAnyPointer && type.anyPointer._isParameter) {
    const p = type.anyPointer.parameter;
    return `parameter:${parameterKey(p.scopeId, p.parameterIndex)}`;
  }
  if (type._isEnum) return `enum:${type.enum.typeId.toString(16)}`;
  if (type._isAnyPointer) {
    if (type.anyPointer._isImplicitMethodParameter)
      return `implicit:${type.anyPointer.implicitMethodParameter.parameterIndex}`;
    return `anyPointer:${type.anyPointer.unconstrained.which()}`;
  }
  return `${type.which()}`;
}

function brandKey(brand: BrandView): string {
  return brand.scopes
    .toArray()
    .map(
      (scope) =>
        `${scope.scopeId.toString(16)}:${scope._isInherit ? "inherit" : scope.bind.map((b) => (b._isType && b.type ? typeKey(b.type) : "unbound")).join(",")}`,
    )
    .sort()
    .join(";");
}

/** Materialize bound structs using the ordinary concrete struct generator.
 * The wire ID and layout remain those of the generic definition. Specializations
 * are local to the consuming module, including when the template is imported.
 */
export function specializeStruct(
  ctx: CodeGeneratorFileContext,
  id: bigint,
  brand: BrandView,
): StructView {
  const node = lookupNode(ctx, id);
  const bindings = new Map<string, TypeView>();
  for (const scope of brand.scopes) {
    if (scope._isBind) {
      for (let i = 0; i < scope.bind.length; i++) {
        const binding = scope.bind.get(i);
        if (
          binding._isType &&
          binding.type &&
          !(
            binding.type._isAnyPointer &&
            !binding.type.anyPointer._isUnconstrained
          )
        ) {
          bindings.set(parameterKey(scope.scopeId, i), binding.type);
        }
      }
    }
  }
  if (bindings.size === 0) return node;
  return specializeWithBindings(ctx, node, bindings);
}

function specializeWithBindings(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
  bindings: Bindings,
): StructView {
  const key = `${node.id.toString(16)}:${[...bindings]
    .map(([key, type]) => `${key}=${typeKey(type)}`)
    .sort()
    .join(";")}`;
  const existing = ctx.specializations.get(key);
  if (existing) return existing;
  if (ctx.specializations.size >= 1024) {
    throw new Error(
      `Too many generic struct specializations in ${ctx.schemaDisplayName}; check for recursively expanding type arguments`,
    );
  }
  const suffix = createHash("sha256").update(key).digest("hex").slice(0, 16);
  const fields: FieldView[] = [];
  const specialized: StructView = {
    id: node.id,
    scopeId: node.scopeId,
    nestedNodes: node.nestedNodes,
    displayName: `${ctx.schemaDisplayName}:${getFullClassName(node)}$${suffix}`,
    displayNamePrefixLength: ctx.schemaDisplayName.length + 1,
    struct: {
      dataWordCount: node.struct.dataWordCount,
      pointerCount: node.struct.pointerCount,
      discriminantCount: node.struct.discriminantCount,
      discriminantOffset: node.struct.discriminantOffset,
      preferredListEncoding: node.struct.preferredListEncoding,
      fields: sequence(fields),
    },
  };
  // Register before walking fields: recursive references reuse this class.
  ctx.specializations.set(key, specialized);
  ctx.specializedNodes.add(specialized);
  for (const field of node.struct.fields) {
    if (field._isSlot) {
      fields.push({
        name: field.name,
        codeOrder: field.codeOrder,
        discriminantValue: field.discriminantValue,
        which: () => field.which(),
        _isSlot: true,
        _isGroup: false,
        get group() {
          return field.group;
        },
        ordinal: field.ordinal,
        slot: {
          offset: field.slot.offset,
          hadExplicitDefault: field.slot.hadExplicitDefault,
          defaultValue: field.slot.defaultValue,
          type: resolveType(field.slot.type, bindings),
        },
      });
    } else {
      const group = specializeWithBindings(
        ctx,
        lookupNode(ctx, field.group.typeId),
        bindings,
      );
      fields.push(field);
      ctx.specializedGroups.set(
        `${getFullClassName(specialized)}:${field.name}`,
        group,
      );
    }
  }
  return specialized;
}

export function resolveGroup(
  ctx: CodeGeneratorFileContext,
  node: StructView,
  field: FieldView,
): StructView {
  return (
    ctx.specializedGroups.get(`${getFullClassName(node)}:${field.name}`) ??
    lookupNode(ctx, field.group.typeId)
  );
}

export function generateSpecializations(ctx: CodeGeneratorFileContext): void {
  for (const [key, node] of ctx.specializations) {
    if (ctx.generatedSpecializations.has(key)) continue;
    ctx.generatedSpecializations.add(key);
    generateStructNode(ctx, node);
  }
}

/** Resolve the complete specialization graph before emitting any classes. */
export function discoverSpecializations(ctx: CodeGeneratorFileContext): void {
  const visit = (node: StructView) => {
    for (const field of node.struct.fields) {
      if (field._isSlot) getJsType(ctx, field.slot.type, false);
    }
  };
  for (const node of ctx.nodes) {
    if (!isLocalNode(ctx, node)) continue;
    if (node._isStruct) visit(node);
    if (node._isInterface) {
      for (const method of node.interface.methods) {
        specializeStruct(ctx, method.paramStructType, method.paramBrand);
        specializeStruct(ctx, method.resultStructType, method.resultBrand);
      }
    }
  }
  // Map iteration visits newly discovered recursive/nested specializations too.
  for (const node of ctx.specializations.values()) visit(node);
}
