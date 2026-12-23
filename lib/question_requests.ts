import { isCanonicalUuid as uuid } from "./uuid.ts";
import type { AssessmentBlueprintCoverageTarget as Target } from "./assessment_blueprint.ts";
export type { Target };
export type Brief = { writer: string; reviewer: string; due: string; instructions: string };
export type Allocation = Brief & { count: number };
export type Decision = "approve" | "return" | "decline";
export type Submission = {
  points: number | null;
  revisionId: string;
  itemId: string;
  revision: number;
  title: string;
  author: string;
  by: string;
  at: string;
  rationale: string;
  reference: string;
  reviewId: string;
  decision?: { kind: Decision; by: string; at: string; note: string };
};
export type Contribution = Brief & {
  id: string;
  draft?: string;
  withdrawn?: string;
  attempts: Submission[];
  spare: boolean;
  placements: string[];
};
export type Event = {
  by: string;
  at: string;
  action: string;
  slot?: string;
  note?: string;
  previous?: Brief;
  target?: Target;
  placement?: string;
  revisionId?: string;
};
export type Settings = { points: number | null; rationale: boolean; reuse: boolean };
export type Plan = Settings & {
  context?: {
    placement: string;
    revision: number;
    title: string;
    index: number;
    stimuli: ReturnType<typeof import("./question_groups.ts").displayMaterial>;
  };
  issued: boolean;
  target: Target;
  slots: Contribution[];
  events: Event[];
};
export type Candidate = {
  revisionId: string;
  itemId: string;
  revision: number;
  title: string;
  points: number | null;
  type: string;
  author: string;
};
export type Stage =
  | "writing"
  | "withdrawn"
  | "pending"
  | "returned"
  | "declined"
  | "ready"
  | "placed"
  | "spare"
  | "blocked";
export type Row = Contribution & {
  stage: Stage;
  reason?: string;
  duplicate?: string;
  published?: string;
  points?: number | null;
  bankState?: string;
  bankReviewer?: string;
  bankNote?: string;
  bankDate?: string;
};
export type Summary = {
  id: string;
  exam: string;
  title: string;
  target: string;
  issued: boolean;
  coordinator: string;
  due: string;
  count: number;
  reviewing: boolean;
};
export type Detail = Omit<Plan, "slots"> & {
  slots: Row[];
  id: string;
  title: string;
  manager: boolean;
  coordinator: string;
  current?: Target;
};
export type Alignment = { program: string; objective: string; revision: string; reason: string };
export type Workspace = {
  actor: string;
  members: Record<string, string>;
  inbox: Summary[];
  detail?: Detail;
  form?: {
    id: string;
    title: string;
    count: number;
    targets: Target[];
    parts: { id: string; title: string }[];
    replace: { id: string; title: string; points: number | null; part: string }[];
    reviewed: boolean;
    programs?: import("./program_map.ts").Packet[];
  };
  candidates?: Candidate[];
};
export type Command =
  | { action: "list" }
  | { action: "form"; exam: string }
  | {
      action: "plan";
      stagePlacement?: string;
      exam: string;
      target: string;
      settings: Settings;
      allocations: Allocation[];
    }
  | { action: "inspect" | "issue"; id: string }
  | { action: "remap"; id: string; target: string }
  | { action: "revise"; id: string; slot: string; brief: Brief }
  | { action: "withdraw"; id: string; slot: string; note: string }
  | { action: "start" | "reserve"; id: string; slot: string }
  | { action: "search"; id: string; slot: string; query: string; page: number }
  | {
      action: "submit";
      id: string;
      slot: string;
      revisionId: string;
      rationale: string;
      reference: string;
    }
  | { action: "decide"; id: string; slot: string; revisionId: string; kind: Decision; note: string }
  | {
      action: "place";
      id: string;
      part: string;
      slots: string[];
      replace?: string;
      alignments?: Alignment[];
      confirmed: true;
    };
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function text(v: unknown, empty = false): v is string {
  return typeof v === "string" && v.length <= 4000 && (empty || !!v.trim());
}
function brief(v: unknown): Brief | null {
  if (
    !record(v) ||
    !uuid(v.writer) ||
    !uuid(v.reviewer) ||
    v.writer === v.reviewer ||
    !text(v.instructions) ||
    !text(v.due) ||
    !/^\d{4}-\d\d-\d\d$/.test(v.due) ||
    !Number.isFinite(Date.parse(v.due)) ||
    new Date(v.due).toISOString().slice(0, 10) !== v.due
  )
    return null;
  return {
    writer: v.writer,
    reviewer: v.reviewer,
    due: v.due,
    instructions: v.instructions.trim(),
  };
}
export function parseRequest(v: unknown): Command | null {
  if (!record(v)) return null;
  const {
    action,
    exam,
    target,
    settings,
    allocations,
    id,
    slot,
    note,
    revisionId,
    kind,
    reference,
    rationale,
    part,
    slots,
    replace,
    query,
    page,
  } = v;
  if (action === "list") return { action };
  if (action === "form" && uuid(exam)) return { action, exam };
  if (
    action === "plan" &&
    uuid(exam) &&
    text(target) &&
    record(settings) &&
    Array.isArray(allocations) &&
    allocations.length &&
    allocations.length <= 200
  ) {
    const { points, rationale: required, reuse } = settings;
    if (
      !(points === null || (typeof points === "number" && Number.isFinite(points) && points > 0)) ||
      typeof required !== "boolean" ||
      typeof reuse !== "boolean"
    )
      return null;
    const lines: Allocation[] = [];
    for (const line of allocations) {
      const b = brief(line);
      if (
        !b ||
        typeof line.count !== "number" ||
        !Number.isSafeInteger(line.count) ||
        line.count < 1
      )
        return null;
      lines.push({ ...b, count: line.count });
    }
    if (lines.reduce((n, l) => n + l.count, 0) > 200) return null;
    if (v.stagePlacement !== undefined && !uuid(v.stagePlacement)) return null;
    return {
      action,
      ...(v.stagePlacement ? { stagePlacement: v.stagePlacement } : {}),
      exam,
      target,
      settings: { points, rationale: required, reuse },
      allocations: lines,
    };
  }
  if (!uuid(id)) return null;
  if (action === "inspect" || action === "issue") return { action, id };
  if (action === "remap" && text(target)) return { action, id, target };
  if (
    action === "place" &&
    v.confirmed === true &&
    uuid(part) &&
    Array.isArray(slots) &&
    slots.length > 0 &&
    slots.length <= 200 &&
    slots.every(uuid) &&
    new Set(slots).size === slots.length &&
    (replace === undefined || (uuid(replace) && slots.length === 1))
  ) {
    const alignments: Alignment[] = [];
    if (v.alignments !== undefined) {
      if (!Array.isArray(v.alignments) || v.alignments.length > 1000) return null;
      for (const a of v.alignments) {
        if (
          !record(a) ||
          !uuid(a.program) ||
          !uuid(a.revision) ||
          !text(a.objective) ||
          !text(a.reason) ||
          a.reason.length > 2000
        )
          return null;
        alignments.push({
          program: a.program,
          revision: a.revision,
          objective: a.objective,
          reason: a.reason.trim(),
        });
      }
    }
    return {
      action,
      id,
      part,
      slots,
      replace,
      confirmed: true,
      ...(alignments.length ? { alignments } : {}),
    };
  }
  if (!uuid(slot)) return null;
  if (action === "revise") {
    const b = brief(v.brief);
    return b ? { action, id, slot, brief: b } : null;
  }
  if (action === "withdraw" && text(note)) return { action, id, slot, note };
  if (action === "start" || action === "reserve") return { action, id, slot };
  if (
    action === "search" &&
    text(query, true) &&
    typeof page === "number" &&
    Number.isSafeInteger(page) &&
    page >= 0 &&
    page < 10000
  )
    return { action, id, slot, query, page };
  if (!uuid(revisionId)) return null;
  if (action === "submit" && text(rationale, true) && text(reference, true))
    return {
      action,
      id,
      slot,
      revisionId,
      rationale: rationale.trim(),
      reference: reference.trim(),
    };
  if (
    action === "decide" &&
    (kind === "approve" || kind === "return" || kind === "decline") &&
    text(note, kind === "approve")
  )
    return { action, id, slot, revisionId, kind, note: note.trim() };
  return null;
}
export function metrics(rows: Row[]) {
  const count = (stage: Stage) => rows.filter((s) => s.stage === stage).length;
  return {
    requested: rows.filter((s) => !s.withdrawn).length,
    submitted: rows.filter((s) => s.attempts.length).length,
    writing: count("writing"),
    pending: count("pending"),
    returned: count("returned"),
    ready: count("ready"),
    placed: count("placed"),
    spare: count("spare"),
  };
}
export const requestsHref = (exam?: string, target?: string) =>
  "/items/requests" +
  (exam ? "?" + new URLSearchParams({ exam, ...(target ? { target } : {}) }) : "");
export const assignmentHref = (id: string) => "/items/requests?id=" + id;
