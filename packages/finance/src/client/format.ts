export function fmtUSD(n: number, showSign = false): string {
  const abs = Math.abs(Math.round(n)).toLocaleString("en-US");
  if (n < 0) return `-$${abs}`;
  if (showSign && n > 0) return `+$${abs}`;
  return `$${abs}`;
}

export function fmtExact(n: number, showSign = false): string {
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (n < 0) return `-$${abs}`;
  if (showSign && n > 0) return `+$${abs}`;
  return `$${abs}`;
}

export function fmtK(n: number, showSign = false): string {
  const val = `${(Math.abs(n) / 1000).toFixed(1)}k`;
  if (n < 0) return `-$${val}`;
  if (showSign && n > 0) return `+$${val}`;
  return `$${val}`;
}

export function fmtDeltaK(n: number): string {
  const val = `${(Math.abs(n) / 1000).toFixed(1)}k`;
  return `${n < 0 ? "-" : "+"}$${val}`;
}
