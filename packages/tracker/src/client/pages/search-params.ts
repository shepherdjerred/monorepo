/** `params` with `key` set to `value`, or removed when it is the default. */
export function withSearchParam(
  params: URLSearchParams,
  key: string,
  value: string,
  defaultValue = "",
): URLSearchParams {
  const next = new URLSearchParams(params);
  if (value === defaultValue) {
    next.delete(key);
  } else {
    next.set(key, value);
  }
  return next;
}
