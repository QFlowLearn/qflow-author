import { isCanonicalUuid } from "./uuid.ts";

export const actions = ["retain", "reteach", "revise", "retire"] as const;
export type Decision = (typeof actions)[number];
export type Stats = {
  scored: number;
  fullCredit: number;
  sampleSize: number;
  pointBiserial: number | null;
  unavailable: string | null;
};
export type Source = {
  assignment: string;
  version: string;
  assessment: string;
  publish: string;
  digest: string;
  title: string;
  date: string;
  minimum: number;
};
export type ResultRow = {
  itemId: string;
  href: string | null;
  decision: Decision | null;
  event: number | null;
  correction: string | null;
  statistics: { original: Stats; current: Stats } | null;
};
export type Snapshot = {
  id: number;
  finished: string;
  attempts: number | null;
  items: ResultRow[];
};
export type Use = {
  maximum?: number | null;
  resource?: string;
  group?: { size?: number; id: string; revision: number; instance: string; title: string };
  section?: string;
  question: string;
  revision: number;
  revisionId: string;
  placement: string | null;
  position: number;
  outcome: string | null;
};
export type Finding = ResultRow & { uses: Use[]; reason?: "missing" | "ambiguous" };
export type Evidence = Omit<Snapshot, "items"> & {
  items: Finding[];
  at: string;
  minimum: number;
  actor: string;
};
/** Count a published group only when every placement has released evidence. */
export function groupResults(e: Evidence) {
  const rows = e.items.flatMap((row) =>
    row.uses.flatMap((use) => (use.group ? [{ row, use, group: use.group }] : [])),
  );
  return [...new Set(rows.map((r) => r.group.instance))].map((instance) => {
    const selected = rows.filter((r) => r.group.instance === instance);
    const { group } = selected[0];
    const visible =
      selected.length === group.size &&
      selected.every((r) => r.row.statistics && typeof r.use.maximum === "number");
    return {
      group,
      original: visible ? selected.reduce((n, r) => n + r.use.maximum!, 0) : null,
      current: visible
        ? selected.reduce(
            (n, r) => n + (r.row.correction === "exclude-from-score" ? 0 : r.use.maximum!),
            0,
          )
        : null,
    };
  });
}
export type Target = { assessment: string; placement: string; revisionId: string };
export const operations = [
  "assign",
  "teach",
  "approve",
  "decline",
  "retire",
  "reinstate",
  "exception",
] as const;
export type Operation = (typeof operations)[number];
export type Entry = {
  action: Operation;
  by: string;
  at: string;
  note: string;
  event: number;
  owner?: string;
  due?: string;
  replacement?: { revision: number; revisionId: string };
  target?: Target;
};
export type FollowUp = {
  id: string;
  question: string;
  revision: number;
  revisionId: string;
  decision: Decision;
  event: number;
  entries: Entry[];
};
export type RecordBook = {
  source: Source;
  receipt: string;
  history: Evidence[];
  tasks: FollowUp[];
  checked: string;
  reopened: boolean;
};
export type Restriction = Pick<FollowUp, "id" | "question" | "revision" | "decision" | "entries">;
export type BookView = RecordBook & {
  latest: Record<string, { revision: number; title: string; author: string; revisionId: string }>;
};
export type Workspace = {
  actor: string;
  steward: boolean;
  members: Record<string, string>;
  sources: Source[];
  books: BookView[];
  offline: boolean;
  restricted: boolean;
  blocked: {
    position: number;
    id: string;
    question: string;
    revision: number;
    retired: boolean;
    target: Target;
  }[];
  preview?: Evidence;
  used?: boolean;
  itemHeld?: boolean;
};
export type Change = {
  action: Operation;
  ids: string[];
  note: string;
  owner?: string;
  due?: string;
  revisionId?: string;
  target?: Target;
};
export type Command =
  | { action: "inspect" }
  | { action: "preview" | "import"; assignment: string; publish: string; snapshot?: number }
  | Change;
export const followUpHref = (exam?: string, item?: string, revision?: number) =>
  "/items/follow-up?" +
  new URLSearchParams({
    ...(exam ? { exam } : {}),
    ...(item ? { item } : {}),
    ...(revision ? { revision: String(revision) } : {}),
  }).toString();

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
function text(x: unknown): x is string {
  return typeof x === "string" && !!x.trim() && x.length <= 2048;
}
function count(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}
function parseSource(v: unknown): Source {
  if (
    !record(v) ||
    !text(v.assignment) ||
    !text(v.version) ||
    !isCanonicalUuid(v.assessment) ||
    !text(v.publish) ||
    !text(v.digest) ||
    !text(v.title) ||
    !text(v.date) ||
    !count(v.minimum) ||
    v.minimum < 1
  )
    throw Error("Invalid review source");
  const { assignment, version, assessment, publish, digest, title, date, minimum } = v;
  return { assignment, version, assessment, publish, digest, title, date, minimum };
}
export function catalog(raw: unknown) {
  if (!record(raw) || raw.schema !== "qflow.review-evidence.v1" || !Array.isArray(raw.sources))
    throw Error("Invalid evidence catalog");
  return raw.sources.map(parseSource);
}
export function sameSource(s: Source, b: Source) {
  return (
    s.publish === b.publish &&
    s.assessment === b.assessment &&
    s.version === b.version &&
    s.assignment === b.assignment &&
    s.digest === b.digest
  );
}
const explanations = new Set([
  "Excluded from scoring",
  "No scored responses",
  "Requires binary, one-point scoring",
  "Different exam forms cannot be pooled",
  "Fewer than two complete attempts",
  "No variation in item credit",
  "No variation in remaining scores",
]);
const adjustments = new Set([
  "exclude-from-score",
  "set-correct-response",
  "award-full-credit",
  "accept-additional-response",
]);
function parseStats(v: unknown, minimum: number): Stats {
  if (
    !record(v) ||
    !count(v.scored) ||
    !count(v.fullCredit) ||
    v.fullCredit > v.scored ||
    !count(v.sampleSize) ||
    [v.scored, v.sampleSize].some((n) => n > 0 && n < minimum) ||
    (v.pointBiserial !== null &&
      (typeof v.pointBiserial !== "number" ||
        !Number.isFinite(v.pointBiserial) ||
        Math.abs(v.pointBiserial) > 1)) ||
    (v.unavailable !== null && (!text(v.unavailable) || !explanations.has(v.unavailable)))
  )
    throw Error("Invalid evidence statistics");
  const { scored, fullCredit, sampleSize, pointBiserial, unavailable } = v;
  return { scored, fullCredit, sampleSize, pointBiserial, unavailable };
}
export function readSnapshot(raw: unknown, s: Source): Snapshot | null {
  if (!record(raw) || raw.schema !== "qflow.review-evidence.v1") throw Error("Invalid review");
  const source = parseSource(raw.source);
  if (!sameSource(source, s) || source.minimum !== s.minimum) throw Error("Different source");
  const v = raw.snapshot;
  if (v === null) return null;
  if (
    !record(v) ||
    !count(v.id) ||
    !text(v.finished) ||
    (v.attempts !== null && (!count(v.attempts) || v.attempts < s.minimum)) ||
    !Array.isArray(v.items) ||
    !v.items.length
  )
    throw Error("Invalid snapshot");
  const seen = new Set<string>();
  const items = v.items.map((x: unknown): ResultRow => {
    if (
      !record(x) ||
      !text(x.itemId) ||
      seen.has(x.itemId) ||
      (x.href !== null && !text(x.href)) ||
      (x.correction !== null && (!text(x.correction) || !adjustments.has(x.correction))) ||
      (x.statistics !== null && !record(x.statistics))
    )
      throw Error("Invalid evidence item");
    seen.add(x.itemId);
    const decision = actions.find((a) => a === x.decision) ?? null;
    if (
      x.decision !== decision ||
      !(x.event === null || count(x.event)) ||
      (decision === null) !== (x.event === null)
    )
      throw Error("Invalid decision");
    return {
      itemId: x.itemId,
      href: x.href,
      event: x.event,
      decision,
      correction: x.correction,
      statistics: x.statistics
        ? {
            original: parseStats(x.statistics.original, s.minimum),
            current: parseStats(x.statistics.current, s.minimum),
          }
        : null,
    };
  });
  return { id: v.id, finished: v.finished, attempts: v.attempts, items };
}
export function parseCommand(v: unknown): Command | null {
  if (!record(v)) return null;
  if (v.action === "inspect") return { action: "inspect" };
  if (
    (v.action === "preview" || v.action === "import") &&
    text(v.assignment) &&
    text(v.publish) &&
    (v.snapshot === undefined || count(v.snapshot))
  )
    return { action: v.action, assignment: v.assignment, publish: v.publish, snapshot: v.snapshot };
  const action = operations.find((a) => a === v.action);
  if (
    !action ||
    !Array.isArray(v.ids) ||
    v.ids.length < 1 ||
    v.ids.length > 1000 ||
    !v.ids.every(isCanonicalUuid) ||
    new Set(v.ids).size !== v.ids.length
  )
    return null;
  const ids: string[] = v.ids;
  if (action === "assign") {
    if (
      !isCanonicalUuid(v.owner) ||
      !text(v.due) ||
      !/^\d{4}-\d\d-\d\d$/.test(v.due) ||
      !Number.isFinite(Date.parse(v.due)) ||
      new Date(v.due).toISOString().slice(0, 10) !== v.due
    )
      return null;
    return { action, ids, note: "", owner: v.owner, due: v.due };
  }
  if (!text(v.note)) return null;
  const note = v.note.trim();
  if (action === "exception") {
    const t = v.target;
    if (
      ids.length !== 1 ||
      !record(t) ||
      !isCanonicalUuid(t.assessment) ||
      !isCanonicalUuid(t.placement) ||
      !isCanonicalUuid(t.revisionId)
    )
      return null;
    return {
      action,
      ids,
      note,
      target: { assessment: t.assessment, placement: t.placement, revisionId: t.revisionId },
    };
  }
  if (action === "approve")
    return isCanonicalUuid(v.revisionId) ? { action, ids, note, revisionId: v.revisionId } : null;
  return { action, ids, note };
}
export function disposition(task: Restriction) {
  return task.entries.findLast((e) => e.action !== "assign" && e.action !== "exception");
}
export function held(task: Restriction, question: string, revision: number, target?: Target) {
  if (task.question !== question || task.decision === "retain" || task.decision === "reteach")
    return false;
  const done = disposition(task);
  if (done?.action === "retire") return true;
  if (done && done.action !== "approve") return false;
  if (
    task.decision === "revise" &&
    (revision < task.revision ||
      task.entries.some((e) => e.action === "approve" && e.replacement?.revision === revision))
  )
    return false;
  return (
    !target ||
    !task.entries.some(
      (e) =>
        e.action === "exception" &&
        e.target?.assessment === target.assessment &&
        e.target.placement === target.placement &&
        e.target.revisionId === target.revisionId,
    )
  );
}
export function ingest(book: RecordBook, evidence: Evidence) {
  const previous = book.history.at(-1);
  if (previous && previous.id > evidence.id) return false;
  book.checked = evidence.at;
  book.reopened = false;
  if (previous?.id !== evidence.id || previous.minimum !== evidence.minimum)
    book.history.push(evidence);
  for (const row of evidence.items) {
    const use = row.uses[0];
    if (
      !use ||
      !row.decision ||
      row.event === null ||
      book.tasks.some((task) => task.event === row.event)
    )
      continue;
    // Reconfirmation can produce another decision event for the same open work.
    // Keep the original task, owner and due date. The snapshots retain both events.
    const existing = book.tasks.find(
      (t) => t.revisionId === use.revisionId && t.decision === row.decision && !disposition(t),
    );
    if (existing) {
      existing.event = row.event;
      continue;
    }
    book.tasks.push({
      id: crypto.randomUUID(),
      question: use.question,
      revision: use.revision,
      revisionId: use.revisionId,
      decision: row.decision,
      event: row.event,
      entries: [],
    });
  }
  return true;
}
