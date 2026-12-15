// Choose the precision after rounding, so 9.99 KB reads "10 KB" as 10 KB does, not "10.0 KB".
function scaled(value: number): string {
  const tenths = value.toFixed(1);
  return Number(tenths) < 10 ? tenths : value.toFixed(0);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kbText = scaled(bytes / 1024);
  if (Number(kbText) < 1024) return `${kbText} KB`;
  const mbText = scaled(bytes / (1024 * 1024));
  if (Number(mbText) < 1024) return `${mbText} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
