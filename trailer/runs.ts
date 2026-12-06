// Which capture run a window comes from, when an edit takes several. Pure.

export interface RunClaim { id: string; clipIds: readonly string[] }

/** Maps every window ID to the one run that holds it. A window in two runs, or a run given twice, is an error: which footage to cut must never be a guess. */
export function claimWindows(runs: readonly RunClaim[]): Map<string, string> {
  const seen = new Set<string>();
  const claim = new Map<string, string>();
  for (const r of runs) {
    if (seen.has(r.id)) throw new Error(`run ${r.id} was given twice`);
    seen.add(r.id);
    for (const id of r.clipIds) {
      const other = claim.get(id);
      if (other === r.id) throw new Error(`run ${r.id} lists window ${id} twice`);
      if (other !== undefined) throw new Error(`window ${id} is in both run ${other} and run ${r.id}: a window must resolve to exactly one run`);
      claim.set(id, r.id);
    }
  }
  return claim;
}
