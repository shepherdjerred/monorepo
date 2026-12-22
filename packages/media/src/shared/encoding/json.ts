import { z } from "zod";

export function nativeJson(value: unknown) {
  const encoded = JSON.stringify(value);
  return z.json().parse(JSON.parse(encoded));
}
