import { useState } from "preact/hooks";
import { type Activity, type CheckOption, plans } from "../lib/follow_up.ts";

import type { ReviewForm } from "../lib/exam_review.ts";
import { scopes, boundary, maximum, type Rule } from "../lib/passing_standard.ts";
import { useLabels } from "./StandardRecord.tsx";
import Input from "../components/ui/Input.tsx";
import Button from "../components/ui/Button.tsx";

const blank: Activity = {
  title: "",
  why: "",
  action: "",
  resource: "",
  contact: "",
  criteria: "",
  verifier: "",
  retry: "",
  review: "",
  days: 7,
};
const fields = ["title", "why", "action", "resource", "contact", "verifier", "retry"] as const;
export function Editor({
  rules,
  index,

  checks,
  change,
}: {
  rules: Rule[];
  index: number;

  checks: CheckOption[];
  change: (a?: Activity) => void;
}) {
  const { t } = useLabels(),
    a = rules[index].followUp;
  const options = checks;
  const selected = options.find((c) => c.version === a?.check);
  const field = (k: (typeof fields)[number] | "criteria" | "review") => (
    <label key={k} class="grid min-w-0 gap-1 text-sm font-medium">
      {t("task" + k)}
      {["title", "contact", "resource", "verifier"].includes(k) && !a?.[k]?.includes("\n") ? (
        <Input
          value={a?.[k]}
          maxLength={1000}
          onInput={(e) => a && change({ ...a, [k]: e.currentTarget.value })}
        />
      ) : (
        <textarea
          rows={k === "action" ? 4 : 2}
          class="ds-textarea w-full font-normal"
          value={a?.[k]}
          maxLength={1000}
          onInput={(e) => a && change({ ...a, [k]: e.currentTarget.value })}
        />
      )}
    </label>
  );
  return (
    <fieldset class="min-w-0 space-y-4 rounded-lg border border-base-300 p-4">
      <label>
        <input
          class="ds-checkbox ds-checkbox-sm"
          type="checkbox"
          checked={!!a}
          onChange={() => change(a ? undefined : blank)}
        />{" "}
        {t("task")}
      </label>
      {a && (
        <>
          {plans(rules)
            .filter((p) => p.index !== index)
            .map((p) => (
              <Button key={p.index} onClick={() => change(p.activity)}>
                {t("taskreuse")} · {p.index + 1} {p.activity.title}
              </Button>
            ))}
          <div class="grid gap-3">
            {fields.slice(0, 4).map(field)}
            <div class="grid gap-3 lg:grid-cols-2">
              {field("contact")}
              {field("verifier")}
            </div>
            {field("retry")}
          </div>
          <div class="grid gap-3 border-t border-base-300 pt-4 text-sm font-medium lg:grid-cols-[10rem_1fr]">
            <label class="block">
              {t("taskdays")}{" "}
              <Input
                type="number"
                min={1}
                max={365}
                value={a.days}
                onInput={(e) => change({ ...a, days: Number(e.currentTarget.value) })}
              />
            </label>
            <label class="block">
              {t("taskmode")}
              <select
                class="ds-select block w-full"
                value={a.check ?? ""}
                onChange={(e) => change({ ...a, check: e.currentTarget.value || undefined })}
              >
                <option value="">{t("taskobserved")}</option>
                {options.map((c) => (
                  <option key={c.version} disabled={!!c.conflicts.length} value={c.version}>
                    {c.title} · {c.version} {c.conflicts.join(", ")}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {a.check && (
            <p>
              {t("tasklatest")}{" "}
              {selected?.preview && (
                <a target="_blank" rel="noreferrer" href={selected.preview}>
                  {selected.title}
                </a>
              )}
            </p>
          )}
          {a.check && (!selected || selected.conflicts.length > 0) && (
            <p role="alert">{t("followUp")}</p>
          )}
          {field("criteria")}
          <p class="text-sm">{t("taskexternal")}</p>
          {field("review")}
        </>
      )}
    </fieldset>
  );
}
export function Preview({
  rules,
  form,
  staff = false,
  edition,
}: {
  rules: Rule[];
  form: ReviewForm;
  staff?: boolean;
  edition?: string;
}) {
  const { t } = useLabels();
  const [mode, set] = useState("all"),
    [hide, mask] = useState(true);
  const tasks = plans(rules);
  if (!tasks.length) return null;
  const visible = staff || mode === "all" ? tasks : mode === "one" ? tasks.slice(0, 1) : [];
  const options = scopes(form);
  const identify = (index: number) => options.find((o) => o.scope === rules[index].scope);
  const groups = new Map<string, typeof tasks>();
  for (const task of visible) {
    const { review, ...a } = task.activity;
    const key = staff ? String(task.index) : JSON.stringify(a, Object.keys(a).sort());
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }
  function handout() {
    const blob = new Blob(
      [
        form.title + " · " + (edition ?? t("proposed")) + "\n\n",
        tasks
          .map(({ index, activity: a }) =>
            [
              t("task") +
                " " +
                (index + 1) +
                " · " +
                (identify(index)?.label ?? rules[index].scope) +
                " ≥ " +
                rules[index].value +
                " " +
                rules[index].unit,
              ...fields.map((k) => t("task" + k) + " — " + a[k]),
              a.days + " " + t("taskdays"),
              a.check ?? t("taskobserved"),
              t("taskcriteria") + " — " + a.criteria,
            ].join("\n"),
          )
          .join("\n\n"),
      ],
      { type: "text/plain;charset=utf-8" },
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "follow-up.txt";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  return (
    <section class="space-y-3 break-words">
      <h3 class="font-semibold">{t("task")}</h3>
      {staff ? (
        <Button onClick={handout}>{t("taskhandout")}</Button>
      ) : (
        <>
          <select
            class="ds-select max-w-full"
            aria-label={t("task")}
            value={mode}
            onChange={(e) => set(e.currentTarget.value)}
          >
            {["one", "all", "boundary", "pending"].map((k) => (
              <option key={k} value={k}>
                {t("task" + k)}
              </option>
            ))}
          </select>
          <label>
            <input
              class="ds-checkbox ds-checkbox-sm"
              type="checkbox"
              checked={hide}
              onChange={() => mask(!hide)}
            />{" "}
            {t("taskhide")}
          </label>
        </>
      )}
      <div aria-live="polite">
        {!visible.length && t("tasknone")}
        {[...groups.values()].map((group) => {
          const { index, activity: a } = group[0];
          return (
            <article class="my-3 border-l-2 pl-3" key={index}>
              <strong>
                {group.map((g) => g.index + 1).join(", ")}. {a.title}
              </strong>
              {group.map(({ index: n }) => {
                const o = identify(n);
                if (!o) return null;
                const max = maximum(form, o),
                  cut = boundary(rules[n], max);
                return staff ? (
                  <p key={n}>
                    {o.label} · {t("question")} {o.members.map((m) => m + 1).join(", ")}
                  </p>
                ) : !hide && cut > 0 ? (
                  <p key={n}>
                    {o.label} · {Math.max(0, Number((cut - 0.01).toFixed(6)))} / {max} ·{" "}
                    {t("below")} {cut}
                  </p>
                ) : null;
              })}
              {fields.slice(1).map((k) => (
                <p key={k}>{a[k]}</p>
              ))}
              <p>
                {t("taskdays")} · {a.days}
              </p>
              {staff && (
                <>
                  <h4>{t("taskcriteria")}</h4>
                  <p>
                    {a.criteria} · {a.check ?? t("taskobserved")}
                  </p>
                  <p>
                    {t("taskreview")} · {a.review}
                  </p>
                </>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
