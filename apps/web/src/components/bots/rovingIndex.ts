/**
 * The item an arrow, Home or End key moves to in a one-axis list that wraps, or null for any
 * other key. Tabs and listboxes share it so they move the same way.
 */
export function rovingIndexForKey(index: number, length: number, key: string): number | null {
  if (length === 0) return null;
  const last = length - 1;
  if (key === "ArrowDown" || key === "ArrowRight") return index >= last ? 0 : index + 1;
  if (key === "ArrowUp" || key === "ArrowLeft") return index <= 0 ? last : index - 1;
  if (key === "Home") return 0;
  if (key === "End") return last;
  return null;
}
