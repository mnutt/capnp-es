import { test, expect } from "vitest";
import { Message, Pointer, Text, utils, type Struct } from "capnp-es";
import { ListMania } from "../fixtures/list-mania";
import { TestAllTypes, TestDefaults } from "../fixtures/test";
import { MultiSegmentArena } from "src/serialization/arena/multi-segment-arena";
import { MSG_INVALID_FRAME_HEADER, MSG_TOO_MANY_SEGMENTS } from "src/errors";

test("near pointer decoding preserves signed offsets and traversal accounting", () => {
  const message = new Message();
  const segment = message.getSegment(0);
  segment.allocate(32);
  // Struct pointer at byte 24, referring backwards to data at byte 8.
  segment.setInt32(24, -3 << 2);
  segment.setUint16(28, 1);
  const p = new Pointer(segment, 24);
  const before = message._capnp.traversalLimit;
  const content = utils.getContent(p);
  expect(content.segment).toBe(segment);
  expect(content.byteOffset).toBe(8);
  expect(message._capnp.traversalLimit).toBe(before - 8);
});

test("public lists retain indexing, callback identity, and snapshot iteration", () => {
  const list = new Message().initRoot(ListMania)._initUint32List(3);
  list.set(0, 10);
  list.set(1, 20);
  list.set(2, 30);
  expect(list[1]).toBe(20);
  expect(list.at(-1)).toBe(30);
  // Exercise callback receiver identity as part of the public Array API.
  // eslint-disable-next-line unicorn/no-array-for-each
  list.forEach((_v, _i, array) => expect(array).toBe(list));
  const iterator = list.values();
  list.set(0, 99);
  expect([...iterator]).toEqual([10, 20, 30]);
  expect([...list]).toEqual([99, 20, 30]);
});

test("internal list access preserves public method receivers and overrides", () => {
  const list = new Message().initRoot(ListMania)._initUint32List(3);
  list.set(0, 11);
  list.set(1, 22);
  list.set(2, 33);
  const get = list.get;
  list.get = function (index) {
    expect(this).toBe(list);
    return get.call(this, index);
  };
  Object.defineProperty(list, "length", {
    get() {
      expect(this).toBe(list);
      return 3;
    },
  });
  expect(list.toArray()).toEqual([11, 22, 33]);
  const context = {};
  /* eslint-disable unicorn/no-array-method-this-argument */
  expect(
    list.map(function (value, index, receiver) {
      expect(this).toBe(context);
      expect(receiver).toBe(list);
      return value + index;
    }, context),
  ).toEqual([11, 23, 35]);
  /* eslint-enable unicorn/no-array-method-this-argument */
});

test("internal text fast path preserves Unicode and public Text indexing", () => {
  const root = new Message().initRoot(ListMania);
  const list = root._initTextList(5);
  const input = ["", "ascii", "café 🦀", "x\u0000y", "unpaired \uD800"];
  for (const [i, s] of input.entries()) list.set(i, s);
  expect([...list]).toEqual(["", "ascii", "café 🦀", "x\u0000y", "unpaired �"]);
  const pointer = utils.getContent(list);
  pointer.byteOffset += 8;
  const text = Text.fromPointer(pointer);
  expect(text[1]).toBe("scii");
  expect(text.get()).toBe("ascii");
  text.set(2, "é");
  expect(text.get()).toBe("asé");
  expect([...list]).toEqual(["", "asé", "café 🦀", "x\u0000y", "unpaired �"]);
  const defaults = new Message().initRoot(TestDefaults);
  expect(defaults.textField).toBe("foo");
  defaults.textField = "🦀";
  expect(defaults.textField).toBe("🦀");
  const empty = new Message();
  expect(
    Text.fromPointer(new Pointer(empty.getSegment(0), 0)).toArray(),
  ).toEqual([]);
});

test("invalid segment tables are rejected before allocating their array", () => {
  const header = new ArrayBuffer(8);
  new DataView(header).setUint32(0, 0xffffffff, true);
  expect(() => new Message(header, false)).toThrow(
    MSG_TOO_MANY_SEGMENTS.slice(0, 12),
  );
  // A count within the limit still requires the entire segment table.
  new DataView(header).setUint32(0, 1, true);
  expect(() => new Message(header, false)).toThrow(MSG_INVALID_FRAME_HEADER);
});

test("short text decoding matches UTF-8 replacement and BOM semantics", () => {
  const list = new Message().initRoot(ListMania)._initTextList(1);
  const decoder = new TextDecoder();
  const cases = [
    [0xef, 0xbb, 0xbf],
    [0xef, 0xbb, 0xbf, 0x61],
    [0x80],
    [0xc2],
    [0xe0, 0x80, 0x80],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x9f, 0xa6, 0x80],
  ];
  for (let length = 0; length <= 12; length++) {
    for (let seed = 0; seed < 16; seed++) {
      cases.push(
        Array.from(
          { length },
          (_, i) => (i * 47 + seed * 31) & (seed < 8 ? 127 : 255),
        ),
      );
    }
  }
  for (const values of cases) {
    const bytes = new Uint8Array(values);
    list.set(0, "x".repeat(bytes.length));
    const pointer = utils.getContent(list);
    const content = utils.getContent(pointer);
    new Uint8Array(
      content.segment.buffer,
      content.byteOffset,
      bytes.length,
    ).set(bytes);
    const expected = decoder.decode(bytes);
    expect(list.get(0)).toBe(expected);
    expect(Text.fromPointer(pointer).get()).toBe(expected);
  }
});

test("growing a single segment preserves earlier list and text handles", () => {
  const message = new Message();
  const root = message.initRoot(ListMania);
  const numbers = root._initUint32List(2);
  numbers.set(0, 123);
  numbers.set(1, 456);
  const list = root._initTextList(4096);
  for (let i = 0; i < list.length; i++) list.set(i, `entry-${i}`);
  numbers.set(1, 789);
  const decoded = new Message(message.toArrayBuffer(), false).getRoot(
    ListMania,
  );
  expect([...decoded.uint32List]).toEqual([123, 789]);
  for (let i = 0; i < decoded.textList.length; i++) {
    expect(decoded.textList.get(i)).toBe(`entry-${i}`);
  }
});

test("text encoding handles UTF-8 boundaries and unpaired surrogates", () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const codes = [
    0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000,
    0xffff,
  ];
  const root = new Message().initRoot(TestDefaults);
  for (const first of codes) {
    for (const second of codes) {
      const input = String.fromCharCode(first, second);
      root.textField = input;
      expect(root.textField).toBe(decoder.decode(encoder.encode(input)));
    }
  }
  for (const count of [255, 256, 257, 4096]) {
    const input = "é".repeat(count - 2) + "🦀";
    root.textField = input;
    expect(root.textField).toBe(input);
  }
});

test.each(["near", "composite", "far"])(
  "field access preserves %s pointer validation and traversal charges",
  (kind) => {
    const message = new Message(
      kind === "far" ? new MultiSegmentArena([new ArrayBuffer(8)]) : undefined,
    );
    const root = message.initRoot(TestAllTypes);
    const struct = kind === "composite" ? root._initStructList(3).get(1) : root;
    struct.uInt32Field = 0x12345678;
    struct.uInt64Field = 0x123456789abcdef0n;
    const reference = (index: number, s: Struct) => {
      utils.checkPointerBounds(index, s);
      const section = utils.getPointerSection(s);
      return new Pointer(
        section.segment,
        section.byteOffset + index * 8,
        s._capnp.depthLimit - 1,
      );
    };
    for (const depth of [1, 8]) {
      struct._capnp.depthLimit = depth;
      for (const index of [-1, 0, 1, 100]) {
        for (const budget of [8, 16, 24, 32, 40, 80, 1024]) {
          const read = (getter: typeof reference) => {
            message._capnp.traversalLimit = budget;
            try {
              const pointer = getter(index, struct);
              return {
                segment: pointer.segment.id,
                offset: pointer.byteOffset,
                depth: pointer._capnp.depthLimit,
                remaining: message._capnp.traversalLimit,
              };
            } catch (error_) {
              return {
                error: String(error_),
                remaining: message._capnp.traversalLimit,
              };
            }
          };
          expect(read(utils.getPointer)).toEqual(read(reference));
        }
      }
    }
    const referenceScalar = (offset: number, s: Struct) => {
      utils.checkDataBounds(offset, 4, s);
      const section = utils.getDataSection(s);
      return section.segment.getUint32(section.byteOffset + offset);
    };
    for (const offset of [-1, 0, 4, 8, 12, 16, 20, 256]) {
      for (const budget of [8, 16, 24, 40, 1024]) {
        const read = (getter: typeof referenceScalar) => {
          message._capnp.traversalLimit = budget;
          try {
            return {
              value: getter(offset, struct),
              remaining: message._capnp.traversalLimit,
            };
          } catch (error_) {
            return {
              error: String(error_),
              remaining: message._capnp.traversalLimit,
            };
          }
        };
        expect(read(utils.getUint32)).toEqual(read(referenceScalar));
      }
    }
  },
);

test.each(["near", "far"])(
  "primitive list access preserves %s location checks and budgets",
  (kind) => {
    const message = new Message(
      kind === "far" ? new MultiSegmentArena([new ArrayBuffer(8)]) : undefined,
    );
    const root = message.initRoot(ListMania);
    if (kind === "far") {
      const { segment } = utils.getContent(root);
      segment.allocate(segment.buffer.byteLength - segment.byteLength);
    }
    const list = root._initUint32List(3);
    list.set(0, 123);
    list.set(1, 456);
    list.set(2, 789);
    expect(utils.getPointerType(list)).toBe(kind === "far" ? 2 : 1);
    for (const index of [-1, 0, 1, 3, 10000]) {
      for (const budget of [8, 16, 24, 1024]) {
        const read = (optimized: boolean) => {
          message._capnp.traversalLimit = budget;
          try {
            const value = optimized
              ? list.get(index)
              : (() => {
                  const c = utils.getContent(list);
                  return c.segment.getUint32(c.byteOffset + index * 4);
                })();
            return { value, budget: message._capnp.traversalLimit };
          } catch (error_) {
            return {
              error: String(error_),
              budget: message._capnp.traversalLimit,
            };
          }
        };
        expect(read(true)).toEqual(read(false));
      }
    }
  },
);

test("scalar offset fast path preserves malformed-content errors", () => {
  const message = new Message();
  const segment = message.getSegment(0);
  segment.allocate(32);
  const root = new TestAllTypes(segment, 0);
  for (const offsetWords of [-2, -1, 0, 4, 5, 10000]) {
    segment.setInt32(0, offsetWords << 2);
    segment.setUint32(4, 1); // one data word, no pointers
    for (const budget of [8, 16, 24, 1024]) {
      const read = (optimized: boolean) => {
        message._capnp.traversalLimit = budget;
        try {
          let value;
          if (optimized) value = utils.getUint32(0, root);
          else {
            utils.checkDataBounds(0, 4, root);
            const c = utils.getDataSection(root);
            value = c.segment.getUint32(c.byteOffset);
          }
          return { value, budget: message._capnp.traversalLimit };
        } catch (error_) {
          return {
            error: String(error_),
            budget: message._capnp.traversalLimit,
          };
        }
      };
      expect(read(true)).toEqual(read(false));
    }
  }
});
