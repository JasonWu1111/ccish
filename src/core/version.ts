/** First `major.minor.patch` in the text, such as the output of `<cli> --version`. */
export function parseVersion(text: string): string | undefined {
  return /\b(\d+\.\d+\.\d+)\b/u.exec(text)?.[1];
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
