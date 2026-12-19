/** Operator-facing progress output for the publish CLI; stdout is its interface. */
export function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

/** Print a usage error to stderr and exit non-zero. */
export function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
