@0x90d77117ce812eb2;
using Generic = import "generic-result.capnp";
struct InstallationState {
  ready @0 :Bool;
}
struct OtherState {
  count @0 :UInt32;
}
struct ConcreteResult {
  union {
    value @0 :InstallationState;
    error @1 :Text;
  }
}
enum First { one @0; }
enum Second { two @0; three @1; }
struct Uses {
  result @0 :Generic.Result(InstallationState);
  other @1 :Generic.Result(OtherState);
  text @2 :Generic.Result(Text);
  list @3 :Generic.Result(List(InstallationState));
  nested @4 :Generic.Result(Generic.Result(InstallationState));
  chain @5 :Generic.Chain(InstallationState);
  grouped @6 :Generic.Grouped(InstallationState);
  results @7 :List(Generic.Result(InstallationState));
  concrete @8 :ConcreteResult;
  raw @9 :Generic.Result;
  envelope @10 :Generic.Envelope(InstallationState);
  data @11 :Generic.Result(Data);
  firstEnum @12 :Generic.Result(List(First));
  secondEnum @13 :Generic.Result(List(Second));
}
interface Installer {
  getState @0 () -> (result :Generic.Result(InstallationState));
  getDirect @1 () -> Generic.Result(InstallationState);
  getOther @2 () -> Generic.Result(OtherState);
  putDirect @3 Generic.Result(InstallationState) -> ();
}
