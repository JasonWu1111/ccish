export type JsonRecord = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a nested field from untrusted JSON; `undefined` when any step is missing. */
export function pick(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** True for `true` and for a present object, the ACP convention for capability flags. */
export function flag(value: unknown): boolean {
  return value === true || isRecord(value);
}
