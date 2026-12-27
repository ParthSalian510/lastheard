/** Reads one counter from a page in the Prometheus text format, added up per source. */
export function readCounts(text: string, metric: string, label: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (!line.startsWith(metric)) continue;
    const next = line[metric.length];
    if (next !== "{" && next !== " ") continue; // Another counter whose name starts the same.
    let at = metric.length;
    let name = "";
    if (next === "{") {
      at++;
      while (line[at] !== "}" && at < line.length) {
        const pair = /\s*([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"\s*,?/y;
        pair.lastIndex = at;
        const m = pair.exec(line);
        if (!m) break;
        if (m[1] === label) name = m[2]!.replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c));
        at = pair.lastIndex;
      }
      if (line[at] !== "}") continue;
      at++;
    }
    const value = Number(line.slice(at).trim().split(/\s+/)[0]);
    if (!Number.isFinite(value)) continue;
    name = name.trim().slice(0, 200);
    counts.set(name, (counts.get(name) ?? 0) + value);
  }
  return counts;
}

export async function fetchCounts(url: string, metric: string, label: string): Promise<Map<string, number>> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!answer.ok) throw new Error(`answered ${answer.status}`);
  return readCounts(await answer.text(), metric, label);
}
