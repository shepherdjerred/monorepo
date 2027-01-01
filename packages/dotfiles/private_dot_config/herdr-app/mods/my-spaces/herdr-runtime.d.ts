// The subset of Herdr's generated runtime API used by the linted Awake module.
declare module "herdr" {
  export function exec(
    command: string,
    args?: string[],
    options?: { cwd?: string; on?: string | null; timeout?: number },
  ): Promise<{ code: number; stdout: string; stderr: string }>;
  export function home(): string;
  export function readTextFile(
    path: string,
    options?: { on?: string | null },
  ): Promise<string | null>;
  export function setShared(key: string, value: unknown): null;
}
