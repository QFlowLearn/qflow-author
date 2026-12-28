import type { MigrationItemDecision, MigrationItemReadiness } from "./migration_types.ts";
import { explainMigrationWarning, parseMigrationWarningCode } from "./migration_warning_catalog.ts";

type Source = {
  stable?: string;
  fingerprint?: string;
  wording?: string | null;
  course?: string;
  category?: string;
  objective?: string;
  affected?: string[];

  filename: string;
  identifier: string;
  href: string;
  hash: string;
  exact: string | null;
};
export type Prior = Source & {
  question: string;
  revision: string;
  localEdit: boolean;
  available: boolean;
};
export type PilotItem = Source & {
  id: string;
  run: string;
  position: number;
  title: string;
  type: string;
  readiness: MigrationItemReadiness;
  warnings: string[];
  categories: string[];
  scoring: string | null;
  decision: MigrationItemDecision;
  reason: string | null;
  reviewer: string | null;
  choice: "copy" | "reuse" | "defer" | "exclude" | null;
  context: string;
  question: string | null;
  revision: string | null;
  owner: string | null;
};
function sourceKey(row: Source) {
  return row.stable !== undefined
    ? JSON.stringify([row.course, row.stable])
    : JSON.stringify([row.filename, row.identifier]);
}

/** History is newest first and already scoped to this workspace, course and collection. */
export function reconcile(items: PilotItem[], history: Prior[]) {
  const wording = new Map<string, Set<string>>();
  for (const row of [...history, ...items])
    if (row.wording && row.fingerprint) {
      const set = wording.get(row.wording) ?? new Set<string>();
      set.add(row.fingerprint);
      wording.set(row.wording, set);
    }
  const previous = new Map<string, Prior>(),
    exact = new Map<string, Prior>();
  for (const prior of history) {
    const key = sourceKey(prior);
    if (!previous.has(key)) previous.set(key, prior);
    const proof = prior.fingerprint ?? prior.exact;
    if (proof && !exact.has(proof)) exact.set(proof, prior);
  }
  const seen = new Set<string>(),
    repeated = new Set<string>();
  for (const item of items) {
    for (const key of [sourceKey(item), item.fingerprint ?? item.exact]) {
      if (!key) continue;
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
  }
  const totals = {
    ready: 0,
    converted: 0,
    decision: 0,
    duplicates: 0,
    created: 0,
    reused: 0,
    outstanding: 0,
    unchanged: 0,
    changed: 0,
    new: 0,
  };
  const causes = new Map<string, number>();
  const records = items.map((item) => {
    const key = sourceKey(item);
    const source = previous.get(key);
    const proof = item.fingerprint ?? item.exact;
    const conflict = !!item.wording && (wording.get(item.wording)?.size ?? 0) > 1;
    const change = !source
      ? "new"
      : (source.fingerprint ?? source.hash) === (item.fingerprint ?? item.hash)
        ? "unchanged"
        : "changed";
    const candidate = source ?? (proof ? exact.get(proof) : undefined);
    const duplicate =
      conflict || !!candidate || repeated.has(key) || !!(proof && repeated.has(proof));
    const canReuse =
      !!candidate &&
      candidate.available &&
      !candidate.localEdit &&
      (item.fingerprint
        ? candidate.fingerprint === item.fingerprint && item.readiness === "ready"
        : change === "unchanged" || (!!item.exact && candidate.exact === item.exact));
    const outcome =
      item.readiness === "ready"
        ? "ready"
        : item.readiness === "minor_review"
          ? "converted"
          : "decision";
    const needsResolution =
      duplicate && !item.choice && !item.revision && item.decision !== "rejected";
    const outstanding =
      needsResolution ||
      item.decision === "pending" ||
      item.choice === "defer" ||
      (item.decision === "accepted" && !item.revision);
    totals[outcome]++;
    totals[change]++;
    if (duplicate) totals.duplicates++;
    if (outstanding) totals.outstanding++;
    if (item.revision) {
      if (item.choice === "reuse") totals.reused++;
      else totals.created++;
    }
    for (const code of new Set(item.warnings)) causes.set(code, (causes.get(code) ?? 0) + 1);
    return {
      ...item,
      outcome,
      change,
      duplicate,
      conflict,
      needsResolution,
      outstanding,
      canReuse,
      candidate: candidate
        ? {
            course: candidate.course,
            question: candidate.question,
            revision: candidate.revision,
            localEdit: candidate.localEdit,
            available: candidate.available,
          }
        : null,
    };
  });
  const exceptions = Array.from(causes, ([code, count]) => ({
    ...explainMigrationWarning(parseMigrationWarningCode(code)),
    count,
  }));
  return { totals, exceptions, records };
}
