// Based on https://github.com/jdiaz5513/capnp-ts (MIT - Julián Díaz)

import { Method } from "./method";

interface InterfaceDefinition {
  methods: Array<Method<any, any>>;
}

interface ClientClass extends InterfaceDefinition {
  readonly interfaceId: bigint;
  readonly $superclasses?: readonly ClientClass[];
}

// Registry keeps track of all interfaces so calls
// can be dispatched properly.
export class Registry {
  static readonly interfaces: Map<bigint, InterfaceDefinition> = new Map();

  static register(id: bigint, def: InterfaceDefinition): void {
    this.interfaces.set(id, def);
  }

  // Browser modules can be bundled without keeping every interface alive.
  // Both endpoints need dispatch metadata, including inherited method IDs.
  static ensureRegistered(client: ClientClass): void {
    if (this.interfaces.has(client.interfaceId)) return;
    this.register(client.interfaceId, client);
    for (const parent of client.$superclasses ?? [])
      this.ensureRegistered(parent);
  }

  static lookup(id: bigint): InterfaceDefinition | undefined {
    return this.interfaces.get(id);
  }
}
