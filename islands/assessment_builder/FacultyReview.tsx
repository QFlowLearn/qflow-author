import { followUpHref } from "../../lib/post_exam.ts";
import { useEffect, useRef, useState } from "preact/hooks";
import { uiEvent } from "../../lib/client/ui_event.ts";
import Button from "../../components/ui/Button.tsx";
import Select from "../../components/ui/Select.tsx";
import Input from "../../components/ui/Input.tsx";
import Textarea from "../../components/ui/Textarea.tsx";
import { assessmentQuestionAnchor } from "../../lib/assessment_content.ts";
import {
  type ExamReviewView,
  type ReviewCommand,
  type Concern,
  type ReviewHistory,
  reviewers,
  reviewProgress,
  planProblems,
  wholeExam,
} from "../../lib/exam_review.ts";
import { useI18n } from "../../lib/i18n/context.tsx";
import { dateLabel } from "./MakeupReport.tsx";
import type { BankPreviewContext } from "./BankQuestionPreview.tsx";
import { FacultyPlan, FormSummary, labels, locationLabel, numbers } from "./FacultyPlan.tsx";
import { FacultyQuestion } from "./FacultyQuestion.tsx";
import { printFaculty } from "./FacultyRecord.tsx";

type Props = { bank: BankPreviewContext; assessmentId: string; onClose: () => void };
function next(view: ExamReviewView) {
  const round = view.history?.rounds.at(-1);
  if (!round) return wholeExam;
  const ids = [...round.form.slots.map((s) => s.id), wholeExam];
  const pending = ids.filter(
    (id) =>
      reviewers(round.plan, id).includes(view.user) &&
      !round.accepted.some((a) => a.slot === id && a.actor === view.user),
  );
  return (
    pending.find(
      (id) => !view.history?.threads.some((x) => x.scope === id && x.required && !x.resolved),
    ) ??
    pending[0] ??
    wholeExam
  );
}

export default function FacultyReview({ bank, assessmentId, onClose }: Props) {
  const i = useI18n(),
    t = labels(i);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, show] = useState<ExamReviewView>();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const [planning, plan] = useState(false);
  const [scope, select] = useState(wholeExam);
  const [reveal, setReveal] = useState(false);
  const [note, write] = useState("");
  const [links, link] = useState("");
  function focus() {
    requestAnimationFrame(() => heading.current?.focus());
  }
  function move(id: string) {
    select(id);
    setReveal(false);
    write("");
    link("");
    focus();
  }
  async function request(command: ReviewCommand, win?: Window) {
    wait(true);
    fail(false);
    try {
      const response = await fetch("/api/assessments/" + assessmentId + "/faculty-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!response.ok) {
        fail(true);
        win?.close();
        return;
      }
      const data: ExamReviewView = await response.json();
      if (win) {
        printFaculty(win, data, i);
        return;
      }
      show(data);
      plan(false);
      if (
        command.action === "inspect" ||
        command.action === "submit" ||
        command.action === "accept" ||
        command.action === "raise"
      )
        move(next(data));
      else if (command.action === "resolve") focus();
    } catch {
      fail(true);
      win?.close();
    } finally {
      wait(false);
    }
  }
  const start = useRef(uiEvent(() => request({ action: "inspect" })));
  useEffect(() => {
    dialog.current?.showModal();
    start.current();
  }, []);
  function close() {
    dialog.current?.close();
    onClose();
  }
  const history = view?.history;
  const round = history?.rounds.length ?? 0;
  const last = history?.rounds.at(-1);
  const prior = history?.rounds.at(-2)?.form;
  const form = last?.form;
  const progress = last && history && reviewProgress(last, history.threads);
  const owns = last && view && reviewers(last.plan, scope).includes(view.user);
  const accepted = last?.accepted.some((a) => a.slot === scope && a.actor === view?.user);
  const linked = form && numbers(form, links);
  const refs = linked?.filter((id) => id !== scope);
  const slot = form?.slots.find((s) => s.id === scope);
  const old = prior?.slots.find((s) => s.id === scope);
  const compare =
    prior && form && form.fingerprint !== prior.fingerprint && (old || scope === wholeExam);
  const dirty = form && form.fingerprint !== view?.current.fingerprint;
  const eligible = last && view && planProblems(last.form, last.plan, view.members).ok;
  const send = uiEvent(request);
  return (
    <dialog
      ref={dialog}
      aria-label={t("open")}
      class="m-auto max-h-[92dvh] w-[min(96vw,70rem)] overflow-y-auto rounded-xl bg-base-100 p-5 text-sm text-base-content shadow-xl backdrop:bg-black/40"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-base-300 pb-3">
        <h2 class="text-xl font-semibold">{t("open")}</h2>
        {history && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              const w = window.open("", "_blank");
              if (w) send({ action: "inspect" }, w);
              else fail(true);
            }}
          >
            {t("print")}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={close}>
          {t("close")}
        </Button>
      </div>
      {failed && <p role="alert">{t("error")}</p>}
      {busy && <progress class="w-full" aria-label={t("open")} />}
      {view && (
        <fieldset class="min-w-0 space-y-4" disabled={busy}>
          {planning || !history || !last || !form || !progress ? (
            <FacultyPlan
              view={view}
              cancel={() => plan(false)}
              submit={(p) =>
                send({ action: "submit", plan: p, round, fingerprint: view.current.fingerprint })
              }
            />
          ) : (
            <>
              <FormSummary form={form} prior={prior} />
              <p>
                {t("round")} {round} · {dateLabel(i, last.time)} · {t("due")} {last.plan.due} ·{" "}
                {t("approver")} · {history.names[last.plan.approver]}
              </p>
              <div
                class="border-y border-base-300 py-3 font-medium tabular-nums"
                role="status"
                aria-live="polite"
              >
                {t("accepted")} {progress.accepted}/{form.slots.length} · {t("changes")}{" "}
                {progress.changes} · {t("pending")} {progress.pending} · {t("concerns")}{" "}
                {progress.open.filter((x) => x.scope === wholeExam).length} · {t("comments")}{" "}
                {history.threads.filter((x) => !x.required).length}
              </div>
              <details>
                <summary>{t("reviewer")}</summary>
                {Array.from(new Set(Object.values(last.plan.content).flat())).map((actor) => {
                  const assigned = form.slots.filter((s) =>
                    last.plan.content[s.id].includes(actor),
                  );
                  const done = last.accepted.filter(
                    (a) => a.actor === actor && a.slot !== wholeExam,
                  ).length;
                  const open = progress.open.filter(
                    (x) => x.owner === actor && x.scope !== wholeExam,
                  ).length;
                  return (
                    <p key={actor}>
                      {history.names[actor]} · {t("accepted")} {done}/{assigned.length} ·{" "}
                      {t("changes")} {open}
                    </p>
                  );
                })}
                <p>
                  {t("whole")} · {history.names[last.plan.whole]} · {t(progress.whole)}
                </p>
              </details>
              {dirty && (
                <div role="alert">
                  <strong>{t("dirty")}</strong>
                  <FormSummary form={view.current} prior={form} />
                </div>
              )}
              {view.publications.map((p) => (
                <p key={p.receipt} class="break-all">
                  {t("round")} {p.round} · {p.channel} · {p.id} ·{" "}
                  <a
                    class="underline"
                    href={"/api/assessments/" + assessmentId + "/receipts/" + p.receipt}
                  >
                    {p.receipt}
                  </a>
                </p>
              ))}
              <a class="link" href={"/items/standard?exam=" + assessmentId}>
                {i.t("assessments.standard.open")}
              </a>
              {view.current.programMaps?.map((m) => (
                <details key={m.program}>
                  <summary>
                    <a href={"/items/programs?exam=" + assessmentId}>
                      {i.t("assessments.program.open")}
                    </a>{" "}
                    · {m.version} · {m.slots.filter((s) => !s.pilot && s.tags.length).length}/
                    {m.slots.length}
                  </summary>
                  <ol>
                    {m.slots.map((s, n) => (
                      <li key={s.placement}>
                        {n + 1}.{" "}
                        {s.pilot
                          ? i.t("assessments.program.pilot")
                          : s.tags.map((t) => t.code + " · " + t.key).join(", ") || "—"}
                      </li>
                    ))}
                  </ol>
                </details>
              ))}
              {!!view.held?.length && (
                <a class="block font-medium underline" href={followUpHref(assessmentId)}>
                  {i.t("assessments.follow.hold")} · {view.held.join(", ")}
                </a>
              )}
              {!eligible && <p role="alert">{t("inactive")}</p>}
              {last.signature ? (
                <p>
                  {t("signed")} · {history.names[last.signature.actor]} ·{" "}
                  {dateLabel(i, last.signature.time)}
                </p>
              ) : (
                last.plan.approver === view.user && (
                  <Button
                    type="button"
                    disabled={!!view.held?.length || dirty || !progress.ready || !eligible}
                    onClick={() => send({ action: "sign", round })}
                  >
                    {t("sign")}
                  </Button>
                )
              )}
              {view.user === history.coordinator && (
                <Button type="button" variant="ghost" onClick={() => plan(true)}>
                  {t("new")}
                </Button>
              )}
              <div class="grid gap-5 md:grid-cols-[15rem_minmax(0,1fr)]">
                <aside>
                  <h3 class="mb-2 font-semibold">{t("overview")}</h3>
                  <Select
                    aria-label={t("scope")}
                    size="sm"
                    value={scope}
                    onChange={(e) => move(e.currentTarget.value)}
                  >
                    <option value={wholeExam}>
                      {t("whole")} · {t(progress.whole)}
                    </option>
                    {form.sections.map((section) => (
                      <optgroup key={section.id} label={section.title}>
                        {form.slots.map(
                          (s, n) =>
                            s.partId === section.id && (
                              <option key={s.id} value={s.id}>
                                #{n + 1} · {t(progress.states[n])} · {s.title}
                              </option>
                            ),
                        )}
                      </optgroup>
                    ))}
                  </Select>
                  <Button type="button" variant="text" onClick={() => move(next(view))}>
                    {t("next")}
                  </Button>
                  {slot && view.current.slots.some((x) => x.id === scope) && (
                    <Button
                      type="button"
                      variant="text"
                      onClick={() => {
                        const id = assessmentQuestionAnchor(scope);
                        close();
                        location.hash = id;
                        document.getElementById(id)?.focus();
                      }}
                    >
                      {t("edit")}
                    </Button>
                  )}
                  {history.threads.map((x) => (
                    <Button
                      key={x.id}
                      type="button"
                      variant="text"
                      onClick={() =>
                        move(form.slots.some((s) => s.id === x.scope) ? x.scope : wholeExam)
                      }
                    >
                      {locationLabel(form, x.scope, i)} ·{" "}
                      {t(x.resolved ? "resolved" : x.required ? "changes" : "comments")}
                    </Button>
                  ))}
                </aside>
                <div class="min-w-0 space-y-4">
                  <h3 ref={heading} tabIndex={-1} class="font-semibold">
                    {locationLabel(form, scope, i)} ·{" "}
                    {reviewers(last.plan, scope)
                      .map((id) => history.names[id])
                      .join(", ")}{" "}
                    {accepted && " · " + t("accepted")}
                  </h3>
                  <div class={compare ? "grid gap-4 lg:grid-cols-2" : ""}>
                    {compare && (
                      <div>
                        <strong>{t("previous")}</strong>
                        <FacultyQuestion bank={bank} form={prior} slot={old} reveal={reveal} />
                      </div>
                    )}
                    <div>
                      {compare && <strong>{t("current")}</strong>}
                      <FacultyQuestion bank={bank} form={form} slot={slot} reveal={reveal} />
                    </div>
                  </div>
                  {slot && !reveal && (
                    <Button type="button" onClick={() => setReveal(true)}>
                      {t("reveal")}
                    </Button>
                  )}
                  {history.threads
                    .filter(
                      (x) =>
                        x.scope === scope ||
                        x.links.includes(scope) ||
                        (scope === wholeExam && !form.slots.some((s) => s.id === x.scope)),
                    )
                    .map((x) => (
                      <Thread
                        key={x.id}
                        thread={x}
                        history={history}
                        user={view.user}
                        send={send}
                        move={move}
                      />
                    ))}
                  {!last.signature && (
                    <div class="space-y-3 border-t border-base-300 pt-3" key={scope}>
                      {owns && !accepted && (
                        <Button
                          type="button"
                          disabled={progress.open.some((x) => x.scope === scope)}
                          onClick={() => send({ action: "accept", round, slots: [scope] })}
                        >
                          {t("accept")}
                        </Button>
                      )}
                      <label class="block">
                        {t("reason")}
                        <Textarea
                          value={note}
                          maxLength={4000}
                          onInput={(e) => write(e.currentTarget.value)}
                        />
                      </label>
                      <label class="block">
                        {t("links")}
                        <Input
                          aria-invalid={!refs}
                          value={links}
                          onInput={(e) => link(e.currentTarget.value)}
                        />
                      </label>
                      {scope === wholeExam &&
                        form.sections.map((section) => (
                          <Button
                            key={section.id}
                            type="button"
                            variant="text"
                            onClick={() =>
                              link(
                                form.slots
                                  .flatMap((s, n) => (s.partId === section.id ? [n + 1] : []))
                                  .join(", "),
                              )
                            }
                          >
                            {t("section")} · {section.title}
                          </Button>
                        ))}
                      <div class="flex gap-3">
                        {(owns ? [true, false] : [false]).map((required) => (
                          <Button
                            key={String(required)}
                            type="button"
                            disabled={!note.trim() || !refs}
                            onClick={() =>
                              refs &&
                              send({ action: "raise", round, scope, links: refs, required, note })
                            }
                          >
                            {t(required ? "request" : "comment")}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </fieldset>
      )}
    </dialog>
  );
}

function Thread({
  thread: x,
  history,
  user,
  send,
  move,
}: {
  thread: Concern;
  history: ReviewHistory;
  user: string;
  send: (cmd: ReviewCommand) => void;
  move: (id: string) => void;
}) {
  const [note, write] = useState("");
  const i = useI18n(),
    t = labels(i);
  const round = history.rounds.length;
  const last = history.rounds[round - 1];
  const source = history.rounds[x.round - 1].form;
  return (
    <article class="space-y-2 border-l-2 border-base-300 pl-4">
      <h4 class="font-semibold">
        {t(x.required ? "changes" : "comments")} · {history.names[x.actor]} · {t("round")} {x.round}
      </h4>
      {[x.scope, ...x.links].map((id) => (
        <Button
          type="button"
          key={id}
          variant="text"
          disabled={id !== wholeExam && !last.form.slots.some((s) => s.id === id)}
          onClick={() => move(id)}
        >
          {locationLabel(source, id, i)} → {locationLabel(last.form, id, i)}
        </Button>
      ))}
      <p class="whitespace-pre-wrap break-words">{x.note}</p>
      {x.responses.map((r) => (
        <p key={r.time} class="whitespace-pre-wrap break-words">
          {history.names[r.actor]} · {dateLabel(i, r.time)} · {r.note}
        </p>
      ))}
      {x.previousResolutions?.map((r) => (
        <p key={r.round}>
          {t("resolved")} · {history.names[r.actor]} · {dateLabel(i, r.time)} → {t("changes")} ·{" "}
          {t("round")} {r.reopened}
        </p>
      ))}
      {x.resolved ? (
        <p>
          {t("resolved")} · {history.names[x.resolved.actor]} · {dateLabel(i, x.resolved.time)}
        </p>
      ) : (
        !last.signature && (
          <>
            <Input
              aria-label={t("reply")}
              maxLength={4000}
              value={note}
              onInput={(e) => write(e.currentTarget.value)}
            />
            <Button
              type="button"
              disabled={!note.trim()}
              onClick={() => {
                send({ action: "reply", round, id: x.id, note });
                write("");
              }}
            >
              {t("reply")}
            </Button>
            {user === x.owner && (
              <Button type="button" onClick={() => send({ action: "resolve", round, id: x.id })}>
                {t("resolve")}
              </Button>
            )}
          </>
        )
      )}
    </article>
  );
}
