@0xccb36ef1b5125a76;

struct Result(T) {
  struct Unused { number @0 :UInt32; }
  union {
    value @0 :T;
    error @1 :Text;
  }
}

struct Grouped(T) {
  group :group {
    value @0 :T;
  }
  struct Inner {
    value @0 :T;
  }
  inner @1 :Inner;
}

struct Chain(T) {
  value @0 :T;
  next @1 :Chain(T);
}

using Dependency = import "generic-dependency.capnp";
struct Envelope(T) {
  item @0 :T;
  stamp @1 :Dependency.Stamp;
  state @2 :Dependency.InstallationState;
}
