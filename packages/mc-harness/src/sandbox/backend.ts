import type { ProviderKind, SandboxCreateRequest } from "#protocol/ipc.ts";
import { providerFor } from "#sandbox/profiles.ts";
import type {
  Progress,
  SandboxBackend,
  SandboxProvider,
} from "#sandbox/provider.ts";
import type { SandboxRecord, SandboxStore } from "#sandbox/record.ts";

/**
 * Every configured provider behind one SandboxBackend. Creates go to the
 * request's provider (else the profile's default); everything else routes by
 * the record's provider. A provider is preflighted on its first create, never at
 * daemon start: a host without Docker still serves `--target live`, and a
 * workstation without cluster access still runs Docker sandboxes.
 */
export class SandboxProviders implements SandboxBackend {
  private readonly checked = new Set<ProviderKind>();

  constructor(
    private readonly providers: Readonly<
      Partial<Record<ProviderKind, SandboxProvider>>
    >,
    private readonly store: SandboxStore,
    private readonly defaultKind: ProviderKind = "docker",
  ) {}

  private provider(kind: ProviderKind): SandboxProvider {
    const provider = this.providers[kind];
    if (provider === undefined) {
      throw new Error(`The ${kind} sandbox provider is not configured`);
    }
    return provider;
  }

  private configured(): SandboxProvider[] {
    return Object.values(this.providers);
  }

  private async hasRecords(kind: ProviderKind): Promise<boolean> {
    const records = await this.store.listFor(kind);
    return records.length > 0;
  }

  /**
   * Whether to reap Docker. Recorded sandboxes always count, so their failures
   * surface. Without records only orphaned containers can remain, and a host
   * where Docker does not answer has none this daemon could remove.
   */
  private async dockerReapable(): Promise<boolean> {
    if (this.checked.has("docker") || (await this.hasRecords("docker"))) {
      return true;
    }
    try {
      await this.provider("docker").preflight();
    } catch {
      return false;
    }
    this.checked.add("docker");
    return true;
  }

  async create(
    request: SandboxCreateRequest,
    progress: Progress,
  ): Promise<SandboxRecord> {
    const kind = providerFor(request);
    const provider = this.provider(kind);
    if (!this.checked.has(kind)) {
      await provider.preflight();
      this.checked.add(kind);
    }
    return provider.create(request, progress);
  }

  async list(): Promise<SandboxRecord[]> {
    const lists = await Promise.all(
      this.configured().map(async (provider) =>
        // Sandboxes are listed from records, so none means nothing to ask.
        (await this.hasRecords(provider.kind)) ? provider.list() : [],
      ),
    );
    return lists.flat();
  }

  async destroy(id: string): Promise<void> {
    const record = await this.store.read(id);
    // Without a record the sandbox may still exist on the default backend.
    await this.provider(record?.provider ?? this.defaultKind).destroy(id);
  }

  async reap(now: Date): Promise<string[]> {
    const reaped: string[] = [];
    for (const provider of this.configured()) {
      if (provider.kind === "docker" && !(await this.dockerReapable())) {
        continue;
      }
      reaped.push(...(await provider.reap(now)));
    }
    return reaped;
  }

  async logs(record: SandboxRecord, tail: number): Promise<string[]> {
    return this.provider(record.provider).logs(record, tail);
  }

  async sendConsole(record: SandboxRecord, command: string): Promise<void> {
    const provider = this.provider(record.provider);
    if (provider.sendConsole === undefined)
      throw new Error("This sandbox provider does not expose a console pipe");
    await provider.sendConsole(record, command);
  }
}
