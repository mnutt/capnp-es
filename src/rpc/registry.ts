// Based on https://github.com/jdiaz5513/capnp-ts (MIT - Julián Díaz)

import { Method } from "./method";

interface InterfaceDefinition {
  methods: Array<Method<any, any>>;
}

interface ClientClass extends InterfaceDefinition {
  readonly interfaceId: bigint;
  readonly $superclasses?: readonly ClientClass[];
}

// A dispatch table can exist before a route loads its generated constructor.
// Keep the two registrations independent, with the same lifetime.
const clients = new Map<bigint, ClientClass>();

class InterfaceMap extends Map<bigint, InterfaceDefinition> {
  override set(id: bigint, def: InterfaceDefinition): this {
    if (
      "interfaceId" in def &&
      def.interfaceId === id &&
      typeof def === "function"
    ) {
      clients.set(id, def as ClientClass);
    }
    return super.set(id, def);
  }

  override delete(id: bigint): boolean {
    clients.delete(id);
    return super.delete(id);
  }

  override clear(): void {
    clients.clear();
    super.clear();
  }
}

// Registry keeps track of all interfaces so calls
// can be dispatched properly.
export class Registry {
  static readonly interfaces: Map<bigint, InterfaceDefinition> =
    new InterfaceMap();

  static register(id: bigint, def: InterfaceDefinition): void {
    this.interfaces.set(id, def);
  }

  // Browser modules can be bundled without keeping every interface alive.
  // Both endpoints need dispatch metadata, including inherited method IDs.
  static ensureRegistered(client: ClientClass): void {
    const id = client.interfaceId;
    if (clients.get(id) === client) return;
    if (this.interfaces.has(id)) {
      clients.set(id, client);
    } else {
      this.register(id, client);
    }
    for (const parent of client.$superclasses ?? [])
      this.ensureRegistered(parent);
  }

  static lookup(id: bigint): InterfaceDefinition | undefined {
    return this.interfaces.get(id);
  }
}

// Property access cannot supply the class like an explicit getter can.
// Keep this separate from Registry so ordinary bindings can tree-shake it.
export function getRegisteredClient<T extends ClientClass>(
  id: bigint,
  name: string,
): T {
  const client = clients.get(id);
  if (typeof client !== "function") {
    throw new TypeError(
      `Missing client for ${name}. Call Registry.ensureRegistered(${name}.Client) before reading this field.`,
    );
  }
  return client as T;
}
