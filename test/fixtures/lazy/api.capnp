@0xbba26a2caa3411e9;

using Options = import "api.shared.capnp".Options;

struct Payload {
  value @0 :Text;
}

interface Factory {
  open @0 (options :Options) -> (service :First);
  other @1 () -> (service :Second);
  nested @2 () -> (service :Nested);

  interface Nested extends(Base) {
    write @0 (options :Options) -> ();
  }
}

interface Base {
  ping @0 () -> ();
}

interface First {
  read @0 () -> (data :Payload);
}

interface Second {
  read @0 () -> (data :Payload);
}

struct Selection {
  union {
    none @0 :Void;
    service @1 :First;
  }
  getService @2 :Text;
}
