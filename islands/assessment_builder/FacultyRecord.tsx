import { render } from "preact";
import type { I18n } from "../../lib/i18n/messages.ts";
import {
  resolutionAt,
  formChanges,
  reviewers,
  wholeExam,
  type ExamReviewView,
  type Stamp,
} from "../../lib/exam_review.ts";
import { labels, locationLabel } from "./FacultyPlan.tsx";
import { dateLabel } from "./MakeupReport.tsx";

/** Only identifiers, scope and decision metadata belong in the printable document. */
export function FacultyRecord({ view, i }: { view: ExamReviewView; i: I18n }) {
  const { history, publications } = view;
  if (!history) return null;
  const t = labels(i);
  const who = ({ actor, time }: Stamp) => history.names[actor] + " · " + dateLabel(i, time);
  return (
    <main>
      <h1>{t("open")}</h1>
      <p>{view.current.id}</p>
      {history.rounds.map((round, index) => {
        const n = index + 1;
        const { form, plan, signature } = round;
        const prior = history.rounds[index - 1];
        const changes = prior && formChanges(prior.form, form);
        const loc = (id: string) => locationLabel(form, id, i);
        const threads = history.threads.filter((x) => x.round <= n);
        return (
          <section key={n}>
            <h2>
              {t("round")} {n} · {form.title}
            </h2>
            <p>
              {who(round)} · {t("due")} {plan.due}
            </p>
            <p>
              {t("form")} · {form.fingerprint}
            </p>
            <p>
              {t("approver")} · {history.names[plan.approver]} ·{" "}
              {signature ? t("signed") + " · " + who(signature) : t("pending")}
            </p>
            {publications
              .filter((x) => x.round === n)
              .map((p) => (
                <p key={p.receipt}>
                  {p.channel} · {p.id} · {p.receipt}
                </p>
              ))}
            {changes && (
              <p>
                {[
                  changes.timing && t("timing"),
                  changes.order && t("order"),
                  changes.sections && t("settings"),
                  ...changes.removed.map(
                    (s) => t("removed") + " " + locationLabel(prior.form, s.id, i),
                  ),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            <table>
              <thead>
                <tr>
                  <th>{t("scope")}</th>
                  <th>{t("reviewer")}</th>
                  <th>{t("accepted")}</th>
                </tr>
              </thead>
              <tbody>
                {[wholeExam, ...form.slots.map((s) => s.id)].map((id) => {
                  const slot = form.slots.find((s) => s.id === id);
                  return (
                    <tr key={id}>
                      <td>
                        {loc(id)}{" "}
                        {slot && "v" + slot.revision + " · " + slot.id + " · " + slot.revisionId}{" "}
                        {changes?.slots
                          .find((x) => x.slot.id === id)
                          ?.changes.map(t)
                          .join(", ")}
                      </td>
                      <td>
                        {reviewers(plan, id)
                          .map((actor) => history.names[actor])
                          .join(", ")}
                      </td>
                      <td>
                        {reviewers(plan, id).map((actor) => {
                          const a = round.accepted.find((x) => x.slot === id && x.actor === actor);
                          return (
                            <div key={actor}>
                              {a
                                ? who(a) + " · " + t("round") + " " + a.from
                                : t(
                                    threads.some(
                                      (x) =>
                                        x.scope === id &&
                                        x.actor === actor &&
                                        x.required &&
                                        !resolutionAt(x, n),
                                    )
                                      ? "changes"
                                      : "pending",
                                  )}
                            </div>
                          );
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {threads.map((x) => {
              const resolved = resolutionAt(x, n);
              return (
                <p key={x.id}>
                  {t(x.required ? "changes" : "comments")} · {who(x)} · {loc(x.scope)}{" "}
                  {x.links.map(loc).join(", ")} ·{" "}
                  {resolved ? t("resolved") + " · " + who(resolved) : "—"}
                </p>
              );
            })}
          </section>
        );
      })}
    </main>
  );
}
export function printFaculty(win: Window, view: ExamReviewView, i: I18n) {
  const doc = win.document;
  doc.documentElement.lang = i.locale;
  doc.title = labels(i)("open");
  const style = doc.createElement("style");
  style.textContent =
    "body{font:10pt/1.5 system-ui;color:#172738;max-width:920px;margin:2em auto}h1,h2{font-family:Georgia,serif}section+section{break-before:page}table{width:100%;table-layout:fixed;text-align:left;border-collapse:collapse}th{background:#eef1f5}td,th{padding:6pt;border-bottom:1px solid #abb6be;vertical-align:top}tr{break-inside:avoid}p,td{overflow-wrap:anywhere}@page{margin:15mm}";
  doc.head.appendChild(style);
  render(<FacultyRecord view={view} i={i} />, doc.body);
  win.print();
}
