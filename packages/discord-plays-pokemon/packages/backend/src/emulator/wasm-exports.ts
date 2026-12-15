function bindWasmExport(
  exports: Bun.WebAssembly.Exports,
  name: string,
): (args: readonly unknown[]) => unknown {
  const value = exports[name];
  if (typeof value !== "function") {
    throw new TypeError(
      `wasm module is missing required function export: ${name}`,
    );
  }
  return (args) => {
    const result: unknown = Reflect.apply(value, undefined, [...args]);
    return result;
  };
}

function callIntegerExport(
  invoke: (args: readonly unknown[]) => unknown,
  name: string,
  args: readonly unknown[],
): number {
  const result = invoke(args);
  if (typeof result !== "number" || !Number.isInteger(result)) {
    throw new TypeError(`wasm export ${name} did not return an integer`);
  }
  return result;
}

export function requireVoidExport(
  exports: Bun.WebAssembly.Exports,
  name: string,
): () => void {
  const invoke = bindWasmExport(exports, name);
  return () => {
    invoke([]);
  };
}

export function requireIntegerExport0(
  exports: Bun.WebAssembly.Exports,
  name: string,
): () => number {
  const invoke = bindWasmExport(exports, name);
  return () => callIntegerExport(invoke, name, []);
}

export function requireIntegerExport1(
  exports: Bun.WebAssembly.Exports,
  name: string,
): (argument: number) => number {
  const invoke = bindWasmExport(exports, name);
  return (argument) => callIntegerExport(invoke, name, [argument]);
}
