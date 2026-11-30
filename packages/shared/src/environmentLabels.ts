/** Labels for a picker, with the host (and port) appended where several environments share a name. */
export function distinctEnvironmentLabels(
  environments: ReadonlyArray<{ readonly label: string; readonly displayUrl: string | null }>,
): Array<string> {
  const counts = new Map<string, number>();
  for (const { label } of environments) counts.set(label, (counts.get(label) ?? 0) + 1);
  return environments.map(({ label, displayUrl }) => {
    if (counts.get(label) === 1 || !displayUrl) return label;
    return `${label} · ${URL.parse(displayUrl)?.host || displayUrl}`;
  });
}
