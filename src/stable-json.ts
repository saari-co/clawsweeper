export function stableJson(value: unknown): string {
  return JSON.stringify(sortStable(value));
}

function compareStableKeys(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function sortStable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortStable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareStableKeys(left, right))
      .map(([key, item]) => [key, sortStable(item)]),
  );
}
