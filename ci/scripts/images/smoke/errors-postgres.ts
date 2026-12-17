import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

async function runPostgresTool(command: string[]): Promise<void> {
  const child = Bun.spawn(command, {
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  const status = await child.exited;
  if (status !== 0) {
    throw new Error(
      `${command.join(" ")} exited with status ${String(status)}`,
    );
  }
}

export async function withErrorsSmokePostgres<T>(
  run: (databaseUrl: string) => Promise<T>,
): Promise<T> {
  const bindir = await Bun.$`pg_config --bindir`.text();
  const postgresBin = bindir.trim();
  const root = await mkdtemp("/tmp/errors-pg.");
  const data = path.join(root, "data");
  const socket = path.join(root, "socket");
  const logPath = path.join(root, "postgres.log");
  const control = [path.join(postgresBin, "pg_ctl"), "-D", data];
  try {
    await mkdir(socket);
    await runPostgresTool([
      path.join(postgresBin, "initdb"),
      "-D",
      data,
      "-U",
      "postgres",
      "--auth=trust",
      "--no-locale",
    ]);
    await runPostgresTool([
      ...control,
      "-w",
      "-t",
      "30",
      "-l",
      logPath,
      "-o",
      `-c listen_addresses= -c unix_socket_directories=${socket}`,
      "start",
    ]);
    // The deployment uses one non-superuser owner for migrations and runtime.
    await runPostgresTool([
      path.join(postgresBin, "psql"),
      "-h",
      socket,
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      "CREATE ROLE errors LOGIN CREATEDB",
      "-c",
      "CREATE DATABASE errors OWNER errors",
    ]);
    const databaseUrl = `postgresql://errors@localhost/errors?host=${socket}`;
    const migrations = Bun.spawn(
      ["bunx", "--no-install", "prisma", "migrate", "deploy"],
      {
        cwd: "/app/packages/errors",
        env: { ...Bun.env, DATABASE_URL: databaseUrl },
        stdout: "inherit",
        stderr: "inherit",
        windowsHide: true,
      },
    );
    if ((await migrations.exited) !== 0) {
      throw new Error("Errors Prisma migrations failed");
    }
    return await run(databaseUrl);
  } catch (error) {
    const log = Bun.file(logPath);
    if (await log.exists()) {
      console.error(await log.text());
    }
    throw error;
  } finally {
    const status = Bun.spawn([...control, "status"], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    if ((await status.exited) === 0) {
      await runPostgresTool([...control, "-m", "fast", "-w", "stop"]);
    }
    await rm(root, { recursive: true, force: true });
  }
}
