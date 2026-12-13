import type * as schema from "../capnp/schema";

/** Read-only compiler inputs. Wire-backed schema readers satisfy these interfaces,
 * while specialized inputs are ordinary objects with no serialization behavior. */
export interface Sequence<T> extends Iterable<T> {
  readonly length: number;
  get(index: number): T;
  toArray(): T[];
  map<U>(fn: (value: T, index: number) => U): U[];
  filter(fn: (value: T, index: number) => boolean): T[];
}

export function sequence<T>(values: readonly T[]): Sequence<T> {
  return {
    get length() {
      return values.length;
    },
    get: (index) => values[index],
    toArray: () => [...values],
    map: (fn) => values.map((value, index) => fn(value, index)),
    filter: (fn) => values.filter((value, index) => fn(value, index)),
    [Symbol.iterator]: () => values[Symbol.iterator](),
  };
}

export interface BrandView {
  readonly scopes: Sequence<{
    readonly scopeId: bigint;
    readonly _isInherit: boolean;
    readonly _isBind: boolean;
    readonly bind: Sequence<{
      readonly _isType: boolean;
      readonly type?: TypeView;
    }>;
  }>;
}

export interface TypeView extends Pick<
  schema.Type,
  | "which"
  | "_isList"
  | "_isStruct"
  | "_isInterface"
  | "_isEnum"
  | "_isAnyPointer"
  | "enum"
  | "anyPointer"
> {
  readonly list: { readonly elementType: TypeView };
  readonly struct: { readonly typeId: bigint; readonly brand: BrandView };
  readonly interface: { readonly typeId: bigint; readonly brand: BrandView };
}

export interface FieldView extends Pick<
  schema.Field,
  | "name"
  | "codeOrder"
  | "discriminantValue"
  | "which"
  | "_isSlot"
  | "_isGroup"
  | "group"
  | "ordinal"
> {
  readonly slot: Pick<
    schema.Field_Slot,
    "offset" | "hadExplicitDefault" | "defaultValue"
  > & {
    readonly type: TypeView;
  };
}

export interface StructView extends Pick<
  schema.Node,
  "id" | "displayName" | "displayNamePrefixLength" | "scopeId" | "nestedNodes"
> {
  readonly struct: Pick<
    schema.Node_Struct,
    | "dataWordCount"
    | "pointerCount"
    | "discriminantCount"
    | "discriminantOffset"
    | "preferredListEncoding"
  > & { readonly fields: Sequence<FieldView> };
}
