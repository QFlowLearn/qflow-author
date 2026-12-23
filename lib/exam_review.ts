import type { AssessmentBlueprint } from "./assessment_blueprint.ts";
import type { AssessmentContentPlacement } from "./assessment_standalone_content.ts";
import type { PartOptions } from "./test_export.ts";
import type { QuestionTypeId } from "./types/registry.ts";
import { isCanonicalUuid } from "./uuid.ts";
import { canonicalJsonStringify } from "./canonical_json.ts";
import { classifyReviewIndependence } from "./publication_evidence.ts";
import type { AssessmentPublicationReview } from "./assessment_publication_review.ts";

export const reviewHref = (id: string) =>
  "/assessments/" + id + "?tool=assessment-plan#faculty-review";
export type ReviewSlot = {
  stimuli?: ReturnType<typeof import("./question_groups.ts").displayMaterial>;
  resource?: string;
  group?: import("./post_exam.ts").Use["group"];
  id: string;
  partId: string;
  itemId: string;
  revisionId: string;
  revision: number;
  author: string;
  title: string;
  targetId: string | null;
  alignment: string;
  questionType: QuestionTypeId;
  points: number | null;
  scoring: string;
  fixed: boolean;
  material: string;
  bank: "independent_review" | "self_review" | "none";
};
export type ReviewSection = {
  id: string;
  title: string;
  options: PartOptions;
  content: { before: number; anchor: AssessmentContentPlacement }[];
};
export type ReviewForm = {
  programMaps?: import("./program_map.ts").Mapping[];
  updatedAt: string;
  id: string;
  title: string;
  blueprint: AssessmentBlueprint;
  sections: ReviewSection[];
  slots: ReviewSlot[];
  canonical: string;
  fingerprint: string;
};
export type Assignments = {
  content: Record<string, string[]>;
  whole: string;
  approver: string;
  due: string;
};
export type Stamp = { actor: string; time: string };
export type Acceptance = Stamp & { slot: string; from: number };
export type Concern = Stamp & {
  id: string;
  round: number;
  scope: string;
  links: string[];
  note: string;
  required: boolean;
  owner: string;
  responses: (Stamp & { note: string; round: number })[];
  resolved?: Stamp & { round: number };
  previousResolutions?: (Stamp & { round: number; reopened: number })[];
};
export type ReviewRound = Stamp & {
  form: ReviewForm;
  plan: Assignments;
  accepted: Acceptance[];
  signature?: Stamp;
};
export type ReviewHistory = {
  coordinator: string;
  rounds: ReviewRound[];
  threads: Concern[];
  names: Record<string, string>;
};
export type ExamReviewView = {
  held?: number[];
  user: string;
  members: Record<string, string>;
  current: ReviewForm;
  history: ReviewHistory | null;
  published: AssessmentPublicationReview;
  publications: { round: number; receipt: string; channel: string; id: string }[];
};
export type ReviewCommand =
  | { action: "inspect" }
  | ({ round: number } & (
      | { action: "submit"; plan: Assignments; fingerprint: string }
      | { action: "accept"; slots: string[] }
      | { action: "raise"; scope: string; links: string[]; note: string; required: boolean }
      | { action: "reply"; id: string; note: string }
      | { action: "resolve"; id: string }
      | { action: "sign" }
    ));
export const wholeExam = "exam";
const scopeId = (v: unknown): v is string => v === wholeExam || isCanonicalUuid(v);
function list(value: unknown, valid: (s: unknown) => boolean): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 1000 &&
    value.every(valid) &&
    new Set(value).size === value.length
  );
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function parsePlan(v: unknown): Assignments | null {
  if (
    !record(v) ||
    !isCanonicalUuid(v.whole) ||
    !isCanonicalUuid(v.approver) ||
    !record(v.content) ||
    typeof v.due !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v.due) ||
    !Number.isFinite(Date.parse(v.due)) ||
    new Date(v.due).toISOString().slice(0, 10) !== v.due
  )
    return null;
  const content: Record<string, string[]> = {};
  for (const [id, reviewers] of Object.entries(v.content)) {
    if (!isCanonicalUuid(id) || !list(reviewers, isCanonicalUuid)) return null;
    content[id] = reviewers;
  }
  return { content, whole: v.whole, approver: v.approver, due: v.due };
}
export function parseReviewCommand(v: unknown): ReviewCommand | null {
  if (!record(v)) return null;
  const { action, round, id } = v;
  if (action === "inspect") return { action };
  if (typeof round !== "number" || !Number.isSafeInteger(round) || round < 0) return null;
  if (action === "submit") {
    const plan = parsePlan(v.plan);
    return plan && typeof v.fingerprint === "string"
      ? { action, round, plan, fingerprint: v.fingerprint }
      : null;
  }
  if (action === "sign") return { action, round };
  if (action === "resolve" && isCanonicalUuid(id)) return { action, round, id };
  if (action === "accept" && list(v.slots, scopeId) && v.slots.length)
    return { action, round, slots: v.slots };
  const note = typeof v.note === "string" ? v.note.trim() : "";
  if (!note || note.length > 4000) return null;
  if (action === "reply" && isCanonicalUuid(id)) return { action, round, id, note };
  if (
    action === "raise" &&
    scopeId(v.scope) &&
    list(v.links, isCanonicalUuid) &&
    !v.links.includes(v.scope) &&
    typeof v.required === "boolean"
  )
    return { action, round, scope: v.scope, links: v.links, note, required: v.required };
  return null;
}

export function reviewers(plan: Assignments, id: string) {
  return id === wholeExam ? [plan.whole] : (plan.content[id] ?? []);
}
export function participants(plan: Assignments, coordinator: string) {
  return [
    ...new Set([coordinator, plan.whole, plan.approver, ...Object.values(plan.content).flat()]),
  ];
}
export function slotChanges(a: ReviewSlot | undefined, b: ReviewSlot) {
  if (!a) return ["added"] as const;
  const changes: ("replacement" | "revision" | "points" | "alignment" | "material")[] = [];
  if (a.itemId !== b.itemId) changes.push("replacement");
  else if (a.revisionId !== b.revisionId) changes.push("revision");
  if (a.points !== b.points || a.scoring !== b.scoring) changes.push("points");
  if (a.alignment !== b.alignment) changes.push("alignment");
  if (a.material !== b.material) changes.push("material");
  return changes;
}
export function formChanges(a: ReviewForm, b: ReviewForm) {
  const same = (x: unknown, y: unknown) => canonicalJsonStringify(x) === canonicalJsonStringify(y);
  const order = (form: ReviewForm) => form.slots.map((s) => [s.id, s.partId, s.fixed]);
  const timing = (form: ReviewForm) => form.sections.map((s) => s.options.timeLimits ?? null);
  return {
    timing: !same(timing(a), timing(b)),
    order: !same(order(a), order(b)),
    sections: !same(a.sections, b.sections),
    removed: a.slots.filter((s) => !b.slots.some((x) => x.id === s.id)),
    slots: b.slots
      .map((s) => ({
        slot: s,
        changes: slotChanges(
          a.slots.find((x) => x.id === s.id),
          s,
        ),
      }))
      .filter((s) => s.changes.length),
  };
}
export function carryForward(
  previous: ReviewRound | undefined,
  form: ReviewForm,
  plan: Assignments,
) {
  if (!previous) return [];
  return previous.accepted.filter((a) => {
    const slot = form.slots.find((s) => s.id === a.slot);
    return (
      slot &&
      reviewers(plan, a.slot).includes(a.actor) &&
      !slotChanges(
        previous.form.slots.find((s) => s.id === a.slot),
        slot,
      ).length
    );
  });
}
export function planProblems(
  form: ReviewForm,
  plan: Assignments,
  members: Record<string, string>,
  prior?: ReviewRound,
) {
  const gaps: string[] = [],
    conflicts: string[] = [],
    overlap: string[] = [];
  for (const slot of form.slots) {
    const users = reviewers(plan, slot.id);
    if (users.length < Math.max(1, prior?.plan.content[slot.id]?.length ?? 0)) gaps.push(slot.id);
    if (users.length > 1) overlap.push(slot.id);
    if (users.some((id) => classifyReviewIndependence(slot.author, id) === "self_review"))
      conflicts.push(slot.id);
  }
  const invalid =
    Object.keys(plan.content).some((id) => !form.slots.some((s) => s.id === id)) ||
    [plan.whole, plan.approver, ...Object.values(plan.content).flat()].some((id) => !members[id]);
  return {
    gaps,
    overlap,
    conflicts,
    ok: !invalid && !gaps.length && !conflicts.length && form.slots.length > 0,
  };
}
export function resolutionAt(thread: Concern, round: number) {
  if (thread.resolved && thread.resolved.round <= round) return thread.resolved;
  return thread.previousResolutions?.find((x) => x.round <= round && x.reopened > round);
}

export function reviewProgress(round: ReviewRound, threads: Concern[]) {
  const open = threads.filter((t) => t.required && !t.resolved);
  const status = (id: string) => {
    if (open.some((t) => t.scope === id)) return "changes" as const;
    const ids = reviewers(round.plan, id);
    return ids.length &&
      ids.every((user) => round.accepted.some((a) => a.actor === user && a.slot === id))
      ? ("accepted" as const)
      : ("pending" as const);
  };
  const states = round.form.slots.map((s) => status(s.id));
  const accepted = states.filter((s) => s === "accepted").length;
  const changes = states.filter((s) => s === "changes").length;
  const whole = status(wholeExam);
  return {
    accepted,
    changes,
    pending: states.length - accepted - changes,
    whole,
    open,
    states,
    ready: accepted === states.length && whole === "accepted" && !open.length,
  };
}
export function reviewSigned(
  history: ReviewHistory,
  form: ReviewForm,
  members: Record<string, string>,
) {
  const round = history.rounds.at(-1);
  return (
    !!round?.signature &&
    round.signature.actor === round.plan.approver &&
    round.form.fingerprint === form.fingerprint &&
    planProblems(form, round.plan, members).ok &&
    reviewProgress(round, history.threads).ready
  );
}

/** Mutate a transaction-local document only after checking the actor and the captured round. */
export function applyReview(
  history: ReviewHistory,
  form: ReviewForm,
  members: Record<string, string>,
  command: Exclude<ReviewCommand, { action: "inspect" }>,
  stamp: Stamp,
) {
  const { actor } = stamp;
  const round = history.rounds.at(-1);
  if (!members[actor] || command.round !== history.rounds.length) return false;
  if (command.action === "submit") {
    const { plan } = command;
    if (
      actor !== history.coordinator ||
      command.fingerprint !== form.fingerprint ||
      !planProblems(form, plan, members, round).ok
    )
      return false;
    for (const id of participants(plan, actor)) history.names[id] = members[id];
    // A resolved cross-question finding needs a fresh decision if the evidence changes.
    const delta = round && formChanges(round.form, form);
    const changed = new Set([
      ...(delta?.slots.map((x) => x.slot.id) ?? []),
      ...(delta?.removed.map((s) => s.id) ?? []),
    ]);
    for (const t of history.threads) {
      if (
        t.resolved &&
        t.required &&
        t.scope === wholeExam &&
        t.links.some((id) => changed.has(id))
      ) {
        (t.previousResolutions ??= []).push({ ...t.resolved, reopened: command.round + 1 });
        delete t.resolved;
      }
      if (t.resolved) continue;
      const assigned = reviewers(plan, t.scope);
      if (!assigned.includes(t.owner)) t.owner = assigned[0] ?? plan.whole;
    }
    history.rounds.push({ ...stamp, form, plan, accepted: carryForward(round, form, plan) });
    return true;
  }
  if (!round || round.signature || !participants(round.plan, history.coordinator).includes(actor))
    return false;
  const owns = (id: string) => reviewers(round.plan, id).includes(actor);
  if (command.action === "sign") {
    if (
      actor !== round.plan.approver ||
      round.form.fingerprint !== form.fingerprint ||
      !planProblems(form, round.plan, members).ok ||
      !reviewProgress(round, history.threads).ready
    )
      return false;
    round.signature = stamp;
    return true;
  }
  if (command.action === "accept") {
    if (
      command.slots.some(
        (id) =>
          !owns(id) || history.threads.some((t) => t.required && !t.resolved && t.scope === id),
      )
    )
      return false;
    for (const slot of command.slots)
      if (!round.accepted.some((a) => a.actor === actor && a.slot === slot))
        round.accepted.push({ ...stamp, slot, from: command.round });
    return true;
  }
  if (command.action === "raise") {
    const { links, scope, note, required } = command;
    const exists = (id: string) => round.form.slots.some((s) => s.id === id);
    if (
      (scope !== wholeExam && !exists(scope)) ||
      !links.every(exists) ||
      (required && !owns(scope))
    )
      return false;
    history.threads.push({
      ...stamp,
      id: crypto.randomUUID(),
      round: command.round,
      scope,
      links,
      note,
      required,
      owner: actor,
      responses: [],
    });
    if (required)
      round.accepted = round.accepted.filter((a) => a.slot !== scope || a.actor !== actor);
    return true;
  }
  const thread = history.threads.find((t) => t.id === command.id);
  if (!thread || thread.resolved) return false;
  if (command.action === "reply")
    thread.responses.push({ ...stamp, round: command.round, note: command.note });
  else {
    if (actor !== thread.owner) return false;
    thread.resolved = { ...stamp, round: command.round };
  }
  return true;
}
