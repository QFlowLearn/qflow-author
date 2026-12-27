import {
  assessBlueprintCoverage,
  type DefinedAssessmentBlueprint,
  type BlueprintPlacement,
  type AssessmentBlueprintCoverageTarget,
} from "./assessment_blueprint.ts";
import { isCanonicalUuid } from "./uuid.ts";

export type Revision = {
  accessDecision?: string;
  exhibits?: string[];
  groupId?: string;
  held?: boolean;
  itemId: string;
  revision: number;
  revisionId: string;
  title: string;
  identity: string | null;
  points: number | null;
  questionType: BlueprintPlacement["questionType"];
};
export type Slot = Revision & {
  id: string;
  section: string;
  sectionId: string;
  blueprintTargetId?: string;
};
export type MakeupReference = {
  id: string;
  title: string;
  updatedAt: string;
  blueprint: DefinedAssessmentBlueprint;
  slots: Slot[];
};
export type ReviewDecision = {
  accessDecision?: string;
  exhibits?: string[];
  id: string;
  revisionId: string;
  kind: "shared" | "unchecked";
  actor: string;
  at: string;
  reason: string;
};
export type MakeupView = {
  reference: MakeupReference;
  current: MakeupReference;
  decisions: ReviewDecision[];
};
export type Candidate = Revision & { verified: boolean };
export type Change = { id: string; original: string; revisionId: string; confirmed: true };
export type MakeupCommand =
  | { action: "inspect" }
  | { action: "create"; title: string }
  | { action: "search"; query: string; targetId: string; page: number }
  | { action: "review"; id: string; revisionId: string; reason: string }
  | { action: "apply"; changes: Change[] };
export type MakeupResponse =
  | { kind: "view"; view: MakeupView }
  | { kind: "source"; source: MakeupReference }
  | { kind: "created"; id: string }
  | { kind: "bank"; items: Candidate[]; more: boolean }
  | { kind: "invalid"; id?: string };

export function parseMakeupCommand(raw: unknown): MakeupCommand | null {
  if (!raw || typeof raw !== "object" || !("action" in raw)) return null;
  const action = raw.action;
  if (action === "inspect") return { action };
  if (
    action === "create" &&
    "title" in raw &&
    typeof raw.title === "string" &&
    raw.title.trim() &&
    raw.title.length <= 200
  )
    return { action, title: raw.title.trim() };
  if (
    action === "search" &&
    "query" in raw &&
    typeof raw.query === "string" &&
    raw.query.length <= 200 &&
    "targetId" in raw &&
    typeof raw.targetId === "string" &&
    "page" in raw &&
    typeof raw.page === "number" &&
    Number.isInteger(raw.page) &&
    raw.page >= 0 &&
    raw.page <= 100000
  )
    return { action, query: raw.query.trim(), targetId: raw.targetId, page: raw.page };
  if (
    action === "review" &&
    "id" in raw &&
    isCanonicalUuid(raw.id) &&
    "revisionId" in raw &&
    isCanonicalUuid(raw.revisionId) &&
    "reason" in raw &&
    typeof raw.reason === "string" &&
    raw.reason.trim() &&
    raw.reason.length <= 500
  )
    return { action, id: raw.id, revisionId: raw.revisionId, reason: raw.reason.trim() };
  if (
    action === "apply" &&
    "changes" in raw &&
    Array.isArray(raw.changes) &&
    raw.changes.length > 0 &&
    raw.changes.length <= 200
  ) {
    const changes: Change[] = [];
    for (const c of raw.changes) {
      if (
        !c ||
        !isCanonicalUuid(c.id) ||
        !isCanonicalUuid(c.original) ||
        !isCanonicalUuid(c.revisionId) ||
        c.confirmed !== true ||
        changes.some((x) => x.id === c.id)
      )
        return null;
      changes.push({ id: c.id, original: c.original, revisionId: c.revisionId, confirmed: true });
    }
    return { action, changes };
  }
  return null;
}

export function totalPoints(rows: readonly Pick<Revision, "points">[]) {
  return rows.reduce<number | null>(
    (sum, row) => (sum === null || row.points === null ? null : sum + row.points),
    0,
  );
}
export function sameQuestion(a: Revision, b: Revision) {
  return a.itemId === b.itemId || (a.identity !== null && a.identity === b.identity);
}
export function overlap(
  reference: readonly Revision[],
  row: Revision,
): "shared" | "unchecked" | "distinct" {
  if (reference.some((other) => other.exhibits?.some((e) => row.exhibits?.includes(e))))
    return "shared";
  if (reference.some((other) => sameQuestion(other, row))) return "shared";
  if (row.identity === null || reference.some((other) => other.identity === null))
    return "unchecked";
  return "distinct";
}

export function aligned(slot: Slot, t: AssessmentBlueprintCoverageTarget) {
  return slot.blueprintTargetId === t.id && slot.questionType === t.questionType;
}
export function compareMakeup(
  view: MakeupView,
  replacements: ReadonlyMap<string, Candidate> = new Map(),
) {
  const { reference, current, decisions } = view;
  const slots = current.slots.map((slot, index) => {
    const candidate = replacements.get(slot.id);
    const row = candidate ? { ...slot, ...candidate } : slot;
    const status = overlap(reference.slots, row);
    const review = decisions.findLast(
      (d) =>
        d.id === row.id &&
        d.revisionId === row.revisionId &&
        d.kind === status &&
        d.accessDecision === row.accessDecision &&
        JSON.stringify(d.exhibits) === JSON.stringify(row.exhibits),
    );
    const reusedMaterial =
      row.exhibits?.filter((e) => reference.slots.some((s) => s.exhibits?.includes(e))) ?? [];
    return { ...row, reusedMaterial, number: index + 1, status, review };
  });
  const rows = slots.map((row) => ({
    ...row,
    repeated: slots.some((other) => row.id !== other.id && sameQuestion(row, other)),
  }));
  const before = assessBlueprintCoverage(reference.blueprint, reference.slots);
  const coverage = assessBlueprintCoverage(current.blueprint, rows);
  const targets = coverage.targets.map((t) => {
    const source = before.targets.find((a) => a.id === t.id);
    const matched = rows.filter((r) => aligned(r, t));
    return {
      ...t,
      source,
      sourcePoints: source ? totalPoints(reference.slots.filter((r) => aligned(r, source))) : null,
      points: totalPoints(matched),
      matched,
      shared: matched.filter((r) => reference.slots.some((s) => sameQuestion(r, s))).length,
      changed:
        !source ||
        source.outcomeId !== t.outcomeId ||
        source.outcomeTitle !== t.outcomeTitle ||
        source.questionType !== t.questionType ||
        source.difficulty !== t.difficulty ||
        source.cognitiveDemand !== t.cognitiveDemand ||
        source.count !== t.count,
    };
  });
  return {
    rows,
    reusedQuestions: rows.filter((r) => reference.slots.some((s) => sameQuestion(r, s))).length,
    reusedGroups: new Set(
      rows.flatMap((r) =>
        r.groupId && reference.slots.some((s) => s.groupId === r.groupId) ? [r.groupId] : [],
      ),
    ).size,
    reusedExhibits: new Set(rows.flatMap((r) => r.reusedMaterial)).size,
    targets,
    coverage,
    before,
    removed: before.targets.filter((a) => !targets.some((t) => t.id === a.id)),
    points: totalPoints(rows),
    sourcePoints: totalPoints(reference.slots),
    shared: rows.filter((r) => reference.slots.some((s) => sameQuestion(r, s))).length,
    unchecked: rows.filter((r) => r.status === "unchecked").length,
    approved: rows.filter((r) => r.status === "shared" && r.review).length,
    repeated: rows.filter((r) => r.repeated).length,
  };
}

/** Exact point matches first. Unverified or unchecked suggestions always need faculty confirmation. */
export function suggestMakeup(
  view: MakeupView,
  slots: readonly Slot[],
  bank: readonly Candidate[],
  initial: ReadonlyMap<string, Candidate> = new Map(),
) {
  const choices = new Map(initial);
  const used = [...view.reference.slots, ...view.current.slots, ...choices.values()];
  for (const exact of [true, false]) {
    for (const slot of slots) {
      if (choices.has(slot.id)) continue;
      const match = bank.find(
        (c) =>
          !c.held &&
          c.questionType === slot.questionType &&
          (!exact || (c.points !== null && c.points === slot.points)) &&
          !used.some((r) => sameQuestion(c, r)),
      );
      if (match) {
        choices.set(slot.id, match);
        used.push(match);
      }
    }
  }
  return choices;
}
