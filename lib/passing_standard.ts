import type { ReviewForm, ReviewSlot } from "./exam_review.ts";
import { conflicts } from "./program_map.ts";

export type Rule = {
  followUp?: import("./follow_up.ts").Activity;
  scope: string;
  unit: "percent" | "points";
  value: string;
};
export type Scope = { scope: string; label: string; members: number[] };
export type Rating = {
  value: number | null;
  note: string;
  conflict: boolean;
  at: string;
  submitted?: boolean;
  sourceRound?: number;
};
export type Round = {
  signature: string;
  aggregate?: { values: number[]; mean: number | null; points: number | null }[];
  chair: string;
  description: string;
  calibration: string;
  judges: string[];
  minimum: number;
  form: ReviewForm;
  ratings: Record<string, Record<string, Rating>>;
  closed?: string;
  discussion?: string;
};
export type Proposal = {
  rules: Rule[];
  reason: string;
  author: string;
  approver: string;
  at: string;
  form: ReviewForm;
  signature: string;
  panel: boolean;
};
export type Edition = Proposal & {
  edition: string;
  approved: string;
  names: Record<string, string>;
  rounds: Round[];
};
export type RecordBook = {
  privateNote?: string;
  rounds: Round[];
  history: Edition[];
  proposal?: Proposal;
  active?: string;
  copy?: { rules: Rule[]; form: ReviewForm };
  withdrawals?: { at: string; reason: string; by: string }[];
};
export type StandardView = {
  checks?: import("./follow_up.ts").CheckOption[];
  form: ReviewForm;
  user: string;
  faculty: Record<string, string>;
  book: RecordBook;
  signature: string;
  director: boolean;
};

export function scopes(f: ReviewForm) {
  const list: Scope[] = [{ scope: "overall", label: "Overall", members: f.slots.map((_, n) => n) }];
  for (const section of f.sections) {
    const members = f.slots.flatMap((s, n) => (s.partId === section.id ? [n] : []));
    if (members.length) list.push({ scope: section.id, label: section.title, members });
  }
  for (const m of f.programMaps ?? []) {
    const bad = conflicts(m);
    for (const s of m.slots) {
      const n = f.slots.findIndex((p) => p.id === s.placement && p.revisionId === s.revision);
      if (n < 0 || s.pilot || bad.has(s.revision)) continue;
      for (const tag of s.tags) {
        const scope = m.program + "/" + tag.key;
        let entry = list.find((x) => x.scope === scope);
        if (!entry) {
          entry = { scope, label: tag.code + " · " + m.version, members: [] };
          list.push(entry);
        }
        if (!entry.members.includes(n)) entry.members.push(n);
      }
    }
  }
  return list;
}
export function maximum(f: ReviewForm, scope: Scope) {
  return Number(scope.members.reduce((a, n) => a + (f.slots[n].points ?? 0), 0).toFixed(9));
}
export function boundary(rule: Rule, max: number) {
  const value = Number(rule.value.replace(",", "."));
  return rule.unit === "points" ? value : Number(((value * max) / 100).toPrecision(15));
}
export function binary(s: ReviewSlot) {
  return (
    s.scoring === "all_or_nothing" && ["single_select", "multi_select"].includes(s.questionType)
  );
}
// Whole points alone do not imply that every integer is reachable.
// Track sums as a bit set. Unknown or unusually large scales get only the mathematical boundary.
export function attainable(form: ReviewForm, scope: Scope, cut: number) {
  const max = maximum(form, scope);
  if (!(cut > 0 && cut <= max) || max > 100000) return null;
  let possible = 1n;
  for (const n of scope.members) {
    const s = form.slots[n];
    if (!binary(s) || !s.points || !Number.isSafeInteger(s.points)) return null;
    possible |= possible << BigInt(s.points);
  }
  const next = possible >> BigInt(Math.ceil(cut));
  return next === 0n ? null : Math.ceil(cut) + (next & -next).toString(2).length - 1;
}
export function unchanged(a: ReviewSlot, b: ReviewSlot) {
  return (
    a.id === b.id &&
    a.revisionId === b.revisionId &&
    a.points === b.points &&
    a.material === b.material &&
    a.alignment === b.alignment &&
    a.scoring === b.scoring
  );
}
export function sameJudgment(previous: ReviewForm, current: ReviewForm, slot: ReviewSlot) {
  const a = previous.slots.find((s) => s.id === slot.id);
  const tags = (f: ReviewForm) =>
    JSON.stringify(
      f.programMaps?.flatMap((m) =>
        m.slots
          .filter((s) => s.placement === slot.id)
          .map((s) => [m.program, m.version, s.pilot, s.tags.map((t) => t.key)]),
      ),
    );
  return !!a && unchanged(a, slot) && tags(previous) === tags(current);
}
export function statistics(r: Round) {
  const rows =
    r.aggregate ??
    r.form.slots.map((s) => {
      const values = r.judges.flatMap((j) => {
        const v = r.ratings[j]?.[s.id];
        return v && !v.conflict && v.value !== null ? [v.value] : [];
      });
      const mean = values.length ? values.reduce((x, y) => x + y, 0) / values.length : null;
      return { values, mean, points: mean === null ? null : (mean * (s.points ?? 0)) / 100 };
    });
  return {
    rows,
    total: rows.every((x) => x.values.length >= r.minimum)
      ? rows.reduce((x, y) => x + (y.points ?? 0), 0)
      : null,
  };
}
export function eligible(form: ReviewForm) {
  return (
    form.slots.length > 0 &&
    form.slots.every((s) => s.points !== null && s.points > 0) &&
    new Set(form.slots.map((s) => s.resource ?? s.itemId)).size === form.slots.length
  );
}
