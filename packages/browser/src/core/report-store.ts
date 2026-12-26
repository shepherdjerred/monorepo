import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type FailureReport,
  FailureReportSchema,
  ReportIdSchema,
} from "#contract/report-schemas.ts";

type ReportLimits = {
  readonly maxAgeMs: number;
  readonly maxReports: number;
  readonly maxBytes: number;
};

const DEFAULT_REPORT_LIMITS: ReportLimits = {
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxReports: 200,
  maxBytes: 200 * 1024 * 1024,
};

const REPORT_FILE = "report.json";
const SCREENSHOT_FILE = "screenshot.jpg";

function createdAtMs(id: string): number {
  return Number(id.split("_")[1]);
}

async function directoryBytes(directory: string): Promise<number> {
  const files = await readdir(directory);
  const sizes = await Promise.all(
    files.map(async (file) => {
      const { size } = await stat(path.join(directory, file));
      return size;
    }),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

/** Failure reports on disk, one directory each, removed oldest first. */
export class ReportStore {
  private writing: Promise<null> = Promise.resolve(null);

  constructor(
    private readonly directory: string,
    private readonly limits: ReportLimits = DEFAULT_REPORT_LIMITS,
  ) {}

  /** Saves one report at a time, so pruning never races another save. */
  async save(report: FailureReport, screenshot: Buffer | null): Promise<void> {
    const previous = this.writing;
    const { promise, resolve } = Promise.withResolvers<null>();
    this.writing = promise;
    await previous;
    try {
      await this.write(report, screenshot);
      await this.prune(Date.now());
    } finally {
      resolve(null);
    }
  }

  private async write(
    report: FailureReport,
    screenshot: Buffer | null,
  ): Promise<void> {
    // The rename publishes the report, so a reader never sees half of one.
    const partial = path.join(this.directory, `.partial-${report.id}`);
    await mkdir(partial, { recursive: true, mode: 0o700 });
    if (screenshot !== null) {
      await writeFile(path.join(partial, SCREENSHOT_FILE), screenshot, {
        mode: 0o600,
      });
    }
    await writeFile(path.join(partial, REPORT_FILE), JSON.stringify(report), {
      mode: 0o600,
    });
    await rename(partial, path.join(this.directory, report.id));
  }

  /** Report IDs that have not expired, newest first. */
  private async ids(nowMs: number): Promise<string[]> {
    const names = await readdir(this.directory);
    return names
      .filter(
        (name) =>
          ReportIdSchema.safeParse(name).success &&
          nowMs - createdAtMs(name) <= this.limits.maxAgeMs,
      )
      .toSorted((a, b) => b.localeCompare(a));
  }

  private async prune(nowMs: number): Promise<void> {
    const keep = new Set<string>();
    let bytes = 0;
    for (const id of await this.ids(nowMs)) {
      bytes += await directoryBytes(path.join(this.directory, id));
      if (keep.size >= this.limits.maxReports || bytes > this.limits.maxBytes) {
        break;
      }
      keep.add(id);
    }
    const names = await readdir(this.directory);
    await Promise.all(
      names
        .filter((name) => name.startsWith("rpt_") && !keep.has(name))
        .map((name) =>
          rm(path.join(this.directory, name), { recursive: true, force: true }),
        ),
    );
  }

  /** Creates the folder and drops expired reports and interrupted saves. */
  async init(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const names = await readdir(this.directory);
    await Promise.all(
      names
        .filter((name) => name.startsWith(".partial-rpt_"))
        .map((name) =>
          rm(path.join(this.directory, name), { recursive: true, force: true }),
        ),
    );
    await this.prune(Date.now());
  }

  async list(): Promise<FailureReport[]> {
    const ids = await this.ids(Date.now());
    const reports = await Promise.all(ids.map((id) => this.read(id)));
    return reports.filter((report) => report !== null);
  }

  /** Null when the report never existed or was pruned. */
  async read(id: string): Promise<FailureReport | null> {
    const file = Bun.file(
      path.join(this.directory, ReportIdSchema.parse(id), REPORT_FILE),
    );
    if (!(await file.exists())) return null;
    return FailureReportSchema.parse(await file.json());
  }

  async readScreenshot(id: string): Promise<Buffer | null> {
    const file = Bun.file(
      path.join(this.directory, ReportIdSchema.parse(id), SCREENSHOT_FILE),
    );
    return (await file.exists()) ? Buffer.from(await file.bytes()) : null;
  }
}
