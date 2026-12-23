import { useState } from "preact/hooks";
import { useI18n } from "../../lib/i18n/context.tsx";
import type { I18n } from "../../lib/i18n/messages.ts";
import Button from "../../components/ui/Button.tsx";
import Select from "../../components/ui/Select.tsx";
import Input from "../../components/ui/Input.tsx";
import { assessBlueprintCoverage } from "../../lib/assessment_blueprint.ts";
import {
  type Assignments,
  type ExamReviewView,
  type ReviewForm,
  carryForward,
  formChanges,
  planProblems,
  reviewers,
  wholeExam,
} from "../../lib/exam_review.ts";
import { dateLabel, formatPoints } from "./MakeupReport.tsx";
import { targetLabel } from "./BankQuestionChooser.tsx";

export const labels = (i: I18n) => (key: string) => i.t("imports.faculty." + key);
export function locationLabel(form: ReviewForm, id: string, i: I18n) {
  if (id === wholeExam) return labels(i)("whole");
  const index = form.slots.findIndex((s) => s.id === id);
  return index < 0 ? labels(i)("removed") : "#" + (index + 1);
}
export function coverage(form: ReviewForm) {
  return form.blueprint._tag === "Defined"
    ? assessBlueprintCoverage(
        form.blueprint,
        form.slots.map((s) => ({
          blueprintTargetId: s.targetId ?? undefined,
          questionType: s.questionType,
        })),
      )
    : undefined;
}
export function FormSummary({ form, prior }: { form: ReviewForm; prior?: ReviewForm }) {
  const i = useI18n(),
    t = labels(i);
  const c = coverage(form);
  const points = form.slots.reduce<number | null>(
    (a, b) => (a === null || b.points === null ? null : a + b.points),
    0,
  );
  const delta = prior && formChanges(prior, form);
  return (
    <div class="space-y-1">
      <h3 class="text-lg font-semibold">{form.title}</h3>
      <p>
        {t("all")} · {form.slots.length} · {t("points")} · {formatPoints(i, points)} · {t("editor")}{" "}
        · {dateLabel(i, form.updatedAt)}
      </p>
      <details>
        <summary>
          {t("form")} · {form.fingerprint.slice(0, 12)}{" "}
          {c && !c.complete && " · " + t("alignment") + " ⚠"}
        </summary>
        <p class="break-all font-mono text-xs">{form.fingerprint}</p>
        {c && (
          <>
            <p>
              {t("gaps")} · {c.unassigned + c.incompatibleQuestionType + c.unknownTarget}
            </p>
            {c.targets.map((x) => (
              <p key={x.id}>
                {targetLabel(i, x)} · {x.actual}/{x.count}
              </p>
            ))}
          </>
        )}
      </details>
      {prior && delta && prior.fingerprint !== form.fingerprint && (
        <div class="border-l-2 border-warning pl-3">
          {delta.timing && <strong>{t("timing")} · </strong>}
          {delta.order && t("order") + " · "}
          {delta.sections && t("settings")}
          {delta.removed.map((s) => (
            <p key={s.id}>
              {locationLabel(prior, s.id, i)} · {t("removed")}
            </p>
          ))}
          {delta.slots.map(({ slot, changes }) => (
            <p key={slot.id}>
              {locationLabel(form, slot.id, i)} · {changes.map(t).join(" · ")}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
/** Convert displayed numbers to placement identities before saving any reference. */
export function numbers(form: ReviewForm, text: string): string[] | null {
  if (!text.trim()) return [];
  const ids = new Set<string>();
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > form.slots.length) return null;
    for (let n = start; n <= end; n++) ids.add(form.slots[n - 1].id);
  }
  return [...ids];
}
export function FacultyPlan({
  view,
  submit,
  cancel,
}: {
  view: ExamReviewView;
  submit: (p: Assignments) => void;
  cancel: () => void;
}) {
  const i = useI18n(),
    t = labels(i);
  const { current: form, history, members, published } = view;
  const prior = history?.rounds.at(-1);
  const [plan, set] = useState<Assignments>(() => ({
    whole: prior?.plan.whole ?? "",
    approver: prior?.plan.approver ?? "",
    due: prior?.plan.due ?? "",
    content: Object.fromEntries(form.slots.map((s) => [s.id, prior?.plan.content[s.id] ?? []])),
  }));
  const [reviewer, choose] = useState("");
  const [scope, select] = useState("all");
  const [range, write] = useState("");
  const c = coverage(form);
  const ids =
    scope === "range"
      ? numbers(form, range)
      : form.slots
          .filter(
            (s) =>
              scope === "all" ||
              scope === "section:" + s.partId ||
              scope === "outcome:" + c?.targets.find((x) => x.id === s.targetId)?.outcomeId,
          )
          .map((s) => s.id);
  function assign(replace: boolean) {
    const content = { ...plan.content };
    for (const id of ids ?? [])
      content[id] = replace ? [reviewer] : [...new Set([...content[id], reviewer])];
    set({ ...plan, content });
  }
  const problems = planProblems(form, plan, members, prior);
  const retained = carryForward(prior, form, plan);
  const needs = form.slots.filter(
    (s) =>
      !plan.content[s.id].length ||
      plan.content[s.id].some(
        (actor) => !retained.some((a) => a.slot === s.id && a.actor === actor),
      ),
  );
  function member(key: string, id: string, change: (v: string) => void) {
    return (
      <label>
        {t(key)}
        <Select aria-label={t(key)} value={id} onChange={(e) => change(e.currentTarget.value)}>
          <option value="">—</option>
          {Object.entries(members).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <div class="space-y-4">
      <FormSummary form={form} prior={prior?.form} />
      <p>
        {t("published")} ·{" "}
        {published.status === "changed"
          ? [
              published.structureChanged && t("settings"),
              t("added") + " " + published.added.length,
              t("removed") + " " + published.removed.length,
              t("revision") + " " + published.edited.length,
            ]
              .filter(Boolean)
              .join(" · ")
          : t(published.status === "current" ? "same" : "unknown")}
      </p>
      {published.status === "changed" && (
        <details>
          <summary>{t("published")}</summary>
          {(["added", "removed", "edited"] as const).map(
            (k) =>
              published[k].length > 0 && (
                <p key={k}>
                  {t(k === "edited" ? "revision" : k)} · {published[k].join(", ")}
                </p>
              ),
          )}
        </details>
      )}
      <div class="grid gap-3 sm:grid-cols-3">
        {member("whole", plan.whole, (whole) => set({ ...plan, whole }))}
        {member("approver", plan.approver, (approver) => set({ ...plan, approver }))}
        <label>
          {t("due")}
          <Input
            type="date"
            value={plan.due}
            onInput={(e) => set({ ...plan, due: e.currentTarget.value })}
          />
        </label>
      </div>
      <div class="flex flex-wrap items-end gap-3 border-y border-base-300 py-4">
        {member("reviewer", reviewer, choose)}
        <label>
          {t("scope")}
          <Select
            aria-label={t("scope")}
            value={scope}
            onChange={(e) => select(e.currentTarget.value)}
          >
            <option value="all">{t("all")}</option>
            <option value="range">{t("range")}</option>
            {form.sections.map((s) => (
              <option key={s.id} value={"section:" + s.id}>
                {t("section")} · {s.title}
              </option>
            ))}
            {form.blueprint._tag === "Defined" &&
              form.blueprint.outcomes.map((o) => (
                <option key={o.id} value={"outcome:" + o.id}>
                  {o.title}
                </option>
              ))}
          </Select>
        </label>
        {scope === "range" && (
          <label>
            {t("range")}
            <Input value={range} onInput={(e) => write(e.currentTarget.value)} />
          </label>
        )}
        <Button type="button" disabled={!ids?.length || !reviewer} onClick={() => assign(false)}>
          {t("add")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!ids?.length || !reviewer}
          onClick={() => assign(true)}
        >
          {t("replace")}
        </Button>
      </div>
      <p role="status">
        {(["gaps", "overlap", "conflicts"] as const)
          .map((k) => t(k) + " " + problems[k].length)
          .join(" · ")}
      </p>
      {prior && (
        <p>
          {t("carried")} {retained.length} · {t("needs")} {needs.length} · {t("whole")}
        </p>
      )}
      <ol class="max-h-60 overflow-auto divide-y divide-base-200" tabIndex={0}>
        {form.slots.map((s, n) => (
          <li class="grid grid-cols-2 gap-3 py-2" key={s.id}>
            <span>
              #{n + 1} · {s.title} · v{s.revision}
            </span>
            <span>
              {reviewers(plan, s.id)
                .map((id) => members[id] ?? t("inactive"))
                .join(", ")}
              {(["gaps", "conflicts", "overlap"] as const).map((k) =>
                problems[k].includes(s.id) ? " · " + t(k) : "",
              )}
              {prior && needs.includes(s) && " · " + t("needs")}
            </span>
          </li>
        ))}
      </ol>
      <p>{t("warning")}</p>
      <Button type="button" disabled={!plan.due || !problems.ok} onClick={() => submit(plan)}>
        {t(prior ? "send" : "submit")}
      </Button>
      {prior && (
        <Button type="button" variant="ghost" onClick={cancel}>
          {t("close")}
        </Button>
      )}
    </div>
  );
}
