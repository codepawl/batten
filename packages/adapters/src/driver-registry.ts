import type {
  DriverKind,
  RuntimeDriver,
  RuntimeInstance,
  RuntimeProfile,
} from "@batten/protocol";

export class DriverRegistry {
  private readonly drivers = new Map<DriverKind, RuntimeDriver>();

  register(driver: RuntimeDriver): void {
    this.drivers.set(driver.kind, driver);
  }

  get(kind: DriverKind): RuntimeDriver | undefined {
    return this.drivers.get(kind);
  }

  listKinds(): DriverKind[] {
    return Array.from(this.drivers.keys());
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    const driver = this.drivers.get(profile.driver);
    if (!driver) {
      throw new Error(
        `No runtime driver registered for kind '${profile.driver}' (profile '${profile.id}')`,
      );
    }
    return driver.createInstance(profile, options);
  }
}
