/** Writes one line to standard output; the scripts' replacement for `console.log`. */
export function writeLine(text = ""): void {
  process.stdout.write(`${text}\n`);
}

/** Aborts the running script with a message for the operator. */
export function fail(message: string): never {
  throw new Error(message);
}
