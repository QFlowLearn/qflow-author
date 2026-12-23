import { useState, useEffect, useRef } from "preact/hooks";
import { I18nProvider, useI18n } from "../lib/i18n/context.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import Button from "../components/ui/Button.tsx";
import Select from "../components/ui/Select.tsx";
import Checkbox from "../components/ui/Checkbox.tsx";
import type { BankPreviewContext } from "./assessment_builder/BankQuestionPreview.tsx";
import { Work } from "./RequestContribution.tsx";
import { useLabels, PlanEditor, Placement, targetName, type Run } from "./RequestPlan.tsx";
import {
  metrics,
  assignmentHref,
  type Workspace,
  type Command,
  type Row,
} from "../lib/question_requests.ts";
import { report } from "./RequestReport.tsx";

type Props = BankPreviewContext & { query: string };
export default function QuestionRequests(props: Props) {
  return (
    <I18nProvider payload={props.payload}>
      <Panel {...props} />
    </I18nProvider>
  );
}
function Panel(props: Props) {
  const i = useI18n(),
    t = useLabels();
  const query = new URLSearchParams(props.query);
  const [view, set] = useState<Workspace>(),
    [busy, wait] = useState(false),
    [message, tell] = useState(""),
    [error, fail] = useState(false);
  const [active, open] = useState(""),
    [checked, select] = useState<string[]>([]);
  const [filter, change] = useState({ writer: "", reviewer: "", due: "", stage: "" });
  const [form, filterForm] = useState(""),
    [outcome, filterTarget] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const matches = (s: Row) =>
    (!filter.due || s.due === filter.due) &&
    (!filter.writer || s.writer === filter.writer) &&
    (!filter.reviewer || s.reviewer === filter.reviewer) &&
    (!filter.stage ||
      (filter.stage === "submitted"
        ? s.attempts.length > 0
        : filter.stage === "requested"
          ? !s.withdrawn
          : filter.stage === s.stage));
  const run: Run = uiEvent(async (c: Command, output?: "print" | "csv") => {
    const win = output === "print" ? window.open("", "_blank") : undefined;
    if (win === null) return;
    wait(true);
    fail(false);
    tell("");
    try {
      const response = await fetch("/api/items/requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(c),
      });
      if (!response.ok) {
        win?.close();
        fail(true);
        const problem: unknown = await response.json().catch(() => null);
        tell(
          problem &&
            typeof problem === "object" &&
            "reason" in problem &&
            typeof problem.reason === "string"
            ? problem.reason
            : "invalid",
        );
        return;
      }
      const data: Workspace = await response.json();
      if (output) {
        report(data, i, win);
        return;
      }
      set(data);
      if (c.action === "plan" && data.detail)
        history.replaceState(null, "", assignmentHref(data.detail.id));
      if (!["list", "form", "inspect", "search"].includes(c.action)) tell("saved");
      if (c.action === "place" || c.action === "remap") select([]);
      if (c.action === "decide" || c.action === "submit" || c.action === "withdraw") {
        const next = data.detail?.slots.find(
          (s) =>
            matches(s) &&
            s.id !== c.slot &&
            (c.action === "decide"
              ? s.reviewer === data.actor && s.stage === "pending"
              : s.writer === data.actor && ["writing", "returned"].includes(s.stage)),
        );
        open(next?.id ?? "");
        requestAnimationFrame(() =>
          (document.getElementById("current-contribution") ?? heading.current)?.focus(),
        );
      }
    } catch {
      win?.close();
      fail(true);
      tell("invalid");
    } finally {
      wait(false);
    }
  });
  const start = useRef(run);
  useEffect(() => {
    const params = new URLSearchParams(props.query),
      id = params.get("id"),
      exam = params.get("exam");
    start.current(
      id ? { action: "inspect", id } : exam ? { action: "form", exam } : { action: "list" },
    );
  }, [props.query]);
  const d = view?.detail,
    f = view?.form;
  const rows = d?.slots.filter(matches) ?? [];
  const activeRow = rows.find((r) => r.id === active);
  function menu(
    label: string,
    value: string,
    values: string[],
    onPick: (value: string) => void,
    name: (id: string) => string = (s) => s,
  ) {
    return (
      <label>
        {t(label)}
        <Select aria-label={t(label)} value={value} onChange={(e) => onPick(e.currentTarget.value)}>
          <option value="">{t("all")}</option>
          {[...new Set(values)].map((id) => (
            <option key={id} value={id}>
              {name(id)}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <main class="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div class="flex flex-wrap items-center gap-4">
        <a class="underline" href="/items/requests">
          {t("inbox")}
        </a>
        {f && (
          <a class="underline" href={"/assessments/" + f.id}>
            {t("exam")}
          </a>
        )}
        {d && <Button onClick={() => run({ action: "inspect", id: d.id })}>{t("refresh")}</Button>}
      </div>
      <h1 class="text-3xl font-semibold">{d?.title ?? f?.title ?? t("inbox")}</h1>
      <div role={error ? "alert" : "status"} class={error ? "text-error" : "text-success"}>
        {message && t(message)}
        {busy && <progress aria-label={t("loading")} />}
      </div>
      {view && (
        <fieldset disabled={busy} class="min-w-0 space-y-6">
          {!d && (
            <>
              {view.inbox.length > 0 ? (
                <section class="space-y-3">
                  <div class="flex gap-4">
                    {menu(
                      "exam",
                      form,
                      view.inbox.map((r) => r.exam),
                      filterForm,
                      (id) => view.inbox.find((r) => r.exam === id)?.title ?? id,
                    )}
                    {menu(
                      "target",
                      outcome,
                      view.inbox.map((r) => r.target),
                      filterTarget,
                    )}
                  </div>
                  {view.inbox
                    .filter(
                      (r) =>
                        (!form || r.exam === form) &&
                        (!f || r.exam === f.id) &&
                        (!outcome || r.target === outcome),
                    )
                    .map((r) => (
                      <a
                        class="flex flex-wrap justify-between gap-3 border-b border-base-300 py-3 underline"
                        key={r.id}
                        href={assignmentHref(r.id)}
                      >
                        <strong>
                          {r.title} · {r.target} · {r.count}
                        </strong>
                        <span>
                          {!r.issued
                            ? t("draft")
                            : r.coordinator === view.actor
                              ? t("coordinate")
                              : r.reviewing
                                ? t("reviewer")
                                : t("writer")}{" "}
                          · {t("due")} {r.due}
                        </span>
                      </a>
                    ))}
                </section>
              ) : (
                !f && <p>{t("empty")}</p>
              )}
              {f && (
                <PlanEditor
                  stagePlacement={query.get("placement") ?? undefined}
                  brief={query.get("objective") ?? ""}
                  short={Number(query.get("short"))}
                  members={view.members}
                  form={f}
                  run={run}
                  initial={query.get("target") ?? ""}
                />
              )}
            </>
          )}
          {d && (
            <>
              <section class="space-y-3">
                <h2 tabIndex={-1} ref={heading} class="text-xl font-semibold">
                  {targetName(d.current ?? d.target, i)}
                  {d.points !== null && " · " + d.points + " " + t("pts")}
                </h2>
                {!d.current && <p role="alert">{t("remap")}</p>}
                {!d.current &&
                  f &&
                  f.targets.map((tg) => (
                    <Button
                      key={tg.id}
                      onClick={() => run({ action: "remap", id: d.id, target: tg.id })}
                    >
                      {t("map")} · {targetName(tg, i)}
                    </Button>
                  ))}
                {!d.issued && (
                  <>
                    <p>{t("rights")}</p>
                    {[...new Set(d.slots.map((s) => s.writer))].map((id) => (
                      <details key={id}>
                        <summary>
                          {t("writer")} · {view.members[id]}
                        </summary>
                        {d.slots
                          .filter((s) => s.writer === id)
                          .map((s) => (
                            <p class="whitespace-pre-wrap" key={s.id}>
                              {s.instructions} · {t("reviewer")} {view.members[s.reviewer]} ·{" "}
                              {s.due}
                            </p>
                          ))}
                      </details>
                    ))}
                    <Button
                      variant="primary"
                      disabled={!d.current}
                      onClick={() => run({ action: "issue", id: d.id })}
                    >
                      {t("issue")}
                    </Button>
                  </>
                )}
                <dl class="flex flex-wrap gap-x-6 gap-y-3 border-y border-base-300 py-4">
                  {Object.entries({ needed: d.current?.remaining, ...metrics(d.slots) }).map(
                    ([key, value]) => (
                      <div key={key}>
                        <dt class="text-sm">{t(key)}</dt>
                        <dd class="text-2xl font-semibold tabular-nums">
                          {key === "needed" || !value ? (
                            (value ?? "—")
                          ) : (
                            <button
                              type="button"
                              class="underline decoration-base-300 underline-offset-4"
                              aria-label={t(key) + " · " + value}
                              onClick={() => {
                                change({ writer: "", reviewer: "", due: "", stage: key });
                                open("");
                              }}
                            >
                              {value}
                            </button>
                          )}
                        </dd>
                      </div>
                    ),
                  )}
                </dl>
                <div class="flex flex-wrap items-end gap-3">
                  {(["writer", "reviewer", "due", "stage"] as const).map((k) =>
                    menu(
                      k,
                      filter[k],
                      k === "stage"
                        ? ["requested", "submitted", ...d.slots.map((s) => s.stage)]
                        : d.slots.map((s) => s[k]),
                      (value) => {
                        change({ ...filter, [k]: value });
                        open("");
                      },
                      (id) => (k === "stage" ? t(id) : (view.members[id] ?? id)),
                    ),
                  )}
                </div>
              </section>
              <ol class="divide-y divide-base-300">
                {rows.map((s) => (
                  <li key={s.id} class="flex flex-wrap items-center gap-4 py-3">
                    {d.manager && s.stage === "ready" && (
                      <Checkbox
                        aria-label={t("select") + " " + (d.slots.indexOf(s) + 1)}
                        checked={checked.includes(s.id)}
                        onChange={(e) =>
                          select(
                            e.currentTarget.checked
                              ? [...checked, s.id]
                              : checked.filter((k) => k !== s.id),
                          )
                        }
                      />
                    )}
                    <button
                      type="button"
                      aria-expanded={s.id === active}
                      aria-controls={s.id === active ? "current-contribution" : undefined}
                      class="flex flex-1 flex-wrap justify-between gap-2 text-left underline"
                      onClick={() => {
                        if (view.candidates) set({ ...view, candidates: undefined });
                        open(s.id === active ? "" : s.id);
                        requestAnimationFrame(() =>
                          (
                            document.getElementById("current-contribution") ?? heading.current
                          )?.focus(),
                        );
                      }}
                    >
                      <span>
                        #{d.slots.indexOf(s) + 1} · {view.members[s.writer] ?? s.writer} ·{" "}
                        {s.attempts.at(-1)?.title ?? s.instructions}{" "}
                        {(!view.members[s.writer] || !view.members[s.reviewer]) && t("members")}
                      </span>
                      <span>
                        {view.members[s.reviewer] ?? s.reviewer} · {s.due} ·{" "}
                        <strong>{t(s.stage)}</strong>
                      </span>
                    </button>
                    {s.reason && (
                      <p>
                        {t(s.reason)} {s.duplicate}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
              {!rows.length && <p>{t("empty")}</p>}
              {activeRow && (
                <Work
                  key={activeRow.id}
                  {...props}
                  row={activeRow}
                  view={view}
                  detail={d}
                  run={run}
                />
              )}
              {d.manager && f && d.issued && <Placement form={f} run={run} d={d} ids={checked} />}
              {d.manager && (
                <>
                  <div class="flex gap-3">
                    <Button onClick={() => run({ action: "inspect", id: d.id }, "print")}>
                      {t("print")}
                    </Button>
                    <Button onClick={() => run({ action: "inspect", id: d.id }, "csv")}>
                      {t("csv")}
                    </Button>
                  </div>
                  <details>
                    <summary>{t("history")}</summary>
                    {d.events.map((e, n) => (
                      <p key={n}>
                        {i.formatDateNamed(new Date(e.at))} · {view.members[e.by] ?? e.by} ·{" "}
                        {t(e.action)}{" "}
                        {e.slot && " #" + (d.slots.findIndex((s) => s.id === e.slot) + 1)}{" "}
                        {e.previous &&
                          [
                            view.members[e.previous.writer] ?? e.previous.writer,
                            view.members[e.previous.reviewer],
                            e.previous.due,
                            e.previous.instructions,
                          ].join(" · ")}{" "}
                        {e.target && targetName(e.target, i)} {e.placement} {e.revisionId} {e.note}
                      </p>
                    ))}
                  </details>
                </>
              )}
            </>
          )}
        </fieldset>
      )}
    </main>
  );
}
