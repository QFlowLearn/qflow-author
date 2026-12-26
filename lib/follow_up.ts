import type { Edition, Rule } from "./passing_standard.ts";
import type { ReviewForm } from "./exam_review.ts";
export type Activity = {
  title: string;
  why: string;
  action: string;
  contact: string;
  resource: string;
  criteria: string;
  verifier: string;
  retry: string;
  days: number;
  review: string;
  check?: string;
};
export type Check = {
  version: string;
  exam: string;
  edition: string;
  title: string;
  preview?: string;
  form: ReviewForm;
};
export type CheckOption = Omit<Check, "form"> & { conflicts: string[] };
export function overlap(a: ReviewForm, b: ReviewForm) {
  const conflicts = new Set<string>();
  for (const s of a.slots)
    for (const t of b.slots) {
      if (s.itemId === t.itemId)
        conflicts.add(
          s.revisionId === t.revisionId ? "Same question" : "Another revision of the same question",
        );
      if (s.group && s.group.id === t.group?.id) conflicts.add("Shared question group");
      if (
        s.stimuli?.some((e) =>
          t.stimuli?.some(
            (f) =>
              (e.id && e.id === f.id) ||
              (e.src && e.src === f.src) ||
              (e.text && e.text === f.text),
          ),
        )
      )
        conflicts.add("Shared exhibit");
    }
  for (const section of a.sections)
    for (const content of section.content) {
      if (
        b.sections.some((x) =>
          x.content.some(
            (y) => JSON.stringify(y.anchor.content) === JSON.stringify(content.anchor.content),
          ),
        )
      )
        conflicts.add("Shared section material");
    }
  return [...conflicts];
}
export function activity(value: unknown, form: ReviewForm, checks: Check[]): Activity | null {
  if (!value || typeof value !== "object") return null;
  const x = value as Record<string, unknown>;
  const field = (k: string) => (typeof x[k] === "string" ? x[k].trim() : "");
  const a: Activity = {
    title: field("title"),
    why: field("why"),
    action: field("action"),
    contact: field("contact"),
    resource: field("resource"),
    criteria: field("criteria"),
    verifier: field("verifier"),
    retry: field("retry"),
    days: Number(x.days),
    review: field("review"),
  };
  if (
    Object.values(a).some((v) => !v || String(v).length > 1000) ||
    !Number.isInteger(a.days) ||
    a.days < 1 ||
    a.days > 365
  )
    return null;
  if (x.check !== undefined) {
    const check = checks.find((c) => c.version === x.check);
    if (!check || check.exam === form.id || overlap(form, check.form).length) return null;
    a.check = check.version;
  }
  if (/^[a-z][a-z0-9+.-]*:\S|^\//i.test(a.resource)) {
    try {
      const u = new URL(a.resource);
      if (
        !/^https:\/\//i.test(a.resource) ||
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        /\/(api|uploads|items|assessments)(\/|$)/i.test(u.pathname)
      )
        return null;
    } catch {
      return null;
    }
  }
  const material = [a.title, a.why, a.action, a.resource, a.retry, a.contact, a.verifier]
    .join(" ")
    .toLowerCase();
  if (
    /\/(api|items|uploads|assessments)\//i.test(material) ||
    [form, ...checks.filter((c) => c.version === a.check).map((c) => c.form)].some((source) =>
      source.slots.some(
        (s) =>
          [s.itemId, s.revisionId, s.resource].some(
            (id) => id && material.includes(id.toLowerCase()),
          ) ||
          s.stimuli?.some((e) =>
            [e.src, e.text].some((v) => v && v.length > 5 && material.includes(v.toLowerCase())),
          ),
      ),
    )
  )
    return null;
  return a;
}
export function plans(rules: Rule[]) {
  return rules.flatMap((r, index) =>
    r.followUp ? [{ index, scope: r.scope, activity: r.followUp }] : [],
  );
}
export function handoff(e: Edition) {
  const tasks = plans(e.rules).map(({ activity: a, ...binding }) => {
    const { review, ...activity } = a;
    return { ...binding, activity };
  });
  return tasks.length
    ? { version: 1, edition: e.edition, approved: e.approved, reviewer: e.approver, tasks }
    : undefined;
}
