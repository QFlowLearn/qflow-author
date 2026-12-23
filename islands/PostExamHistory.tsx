import { render } from "preact";
import type { I18n } from "../lib/i18n/messages.ts";
import {
  disposition,
  type BookView,
  type Evidence,
  type FollowUp,
  type Stats,
  type Workspace,
} from "../lib/post_exam.ts";

export const labels = (i: I18n) => (key: string) => i.t("items.follow." + key);
export function status(task: FollowUp) {
  const done = disposition(task);
  return done?.action === "retire"
    ? "retired"
    : done || task.decision === "retain"
      ? "closed"
      : "open";
}
export const assigned = (task: FollowUp) => task.entries.findLast((e) => e.action === "assign");
export function findings(view: Workspace) {
  return view.books.flatMap((book) =>
    book.tasks.map((task) => {
      const row = book.history.flatMap((h) => h.items).find((r) => r.event === task.event);
      const use = row?.uses[0];
      return {
        book,
        task,
        outcome: use?.outcome ?? "",
        position: use?.position,
        owner: assigned(task),
      };
    }),
  );
}
function value(s: Stats | undefined, i: I18n) {
  if (!s) return labels(i)("private");
  return [
    s.fullCredit + "/" + s.scored,
    s.scored
      ? i.formatNumber(s.fullCredit / s.scored, { style: "percent", maximumFractionDigits: 1 })
      : "—",
    s.pointBiserial === null
      ? (s.unavailable ?? "—")
      : i.formatNumber(s.pointBiserial, { maximumFractionDigits: 3 }) + " (n=" + s.sampleSize + ")",
  ].join(" · ");
}
import { groupResults } from "../lib/post_exam.ts";
export function HistoryTable({ i, evidence: e }: { i: I18n; evidence: Evidence }) {
  const t = labels(i);
  const matches = e.items.filter((r) => r.uses.length);
  return (
    <div class="space-y-2 py-2">
      <p class="font-medium tabular-nums">
        {i.formatDateNamed(new Date(e.finished))} · {t("attempts")} {e.attempts ?? "—"} ·{" "}
        {t("matched")} {matches.reduce((n, r) => n + r.uses.length, 0)} · {t("unmatched")}{" "}
        {e.items.length - matches.length} · {t("held")}{" "}
        {matches.filter((r) => r.decision === "revise" || r.decision === "retire").length} ·{" "}
        {t("reteach")} {matches.filter((r) => r.decision === "reteach").length}
        {e.items.some((r) => !r.statistics) && (
          <>
            {" "}
            · {t("private")} {e.items.filter((r) => !r.statistics).length}
          </>
        )}
      </p>
      {groupResults(e).map(({ group, original, current }) => (
        <p key={group.instance}>
          {group.title} · r{group.revision} · {i.t("items.program.points")} {original ?? "—"} →{" "}
          {current ?? "—"}
        </p>
      ))}
      <div class="overflow-x-auto" tabIndex={0}>
        <table class="w-full text-left text-sm tabular-nums">
          <caption class="py-2 text-left">{t("statistics")}</caption>
          <thead>
            <tr>
              {["uses", "original", "current", "change", "decision"].map((k) => (
                <th key={k} class="border-b border-base-300 py-2 pr-4">
                  {t(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {e.items.map((row) => {
              const use = row.uses[0];
              return (
                <tr key={row.itemId} class="border-b border-base-200">
                  <td class="py-3 pr-4">
                    {use ? (
                      <>
                        <a class="underline" href={"/items/" + use.question}>
                          {row.uses.map((u) => "#" + u.position).join(", ")} · v{use.revision}
                        </a>
                        {row.uses.length > 1 && <small class="block">{t("combined")}</small>}
                      </>
                    ) : (
                      <>
                        {row.itemId} · {t(row.reason ?? "missing")}
                      </>
                    )}
                  </td>
                  <td class="pr-4">{value(row.statistics?.original, i)}</td>
                  <td class="pr-4">{value(row.statistics?.current, i)}</td>
                  <td class="pr-3">{row.correction ? t(row.correction) : "—"}</td>
                  <td>{row.decision ? t(row.decision) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
export function History({ book, i }: { book: BookView; i: I18n }) {
  const t = labels(i);
  return (
    <section class="border-t border-base-300 py-4">
      <h3 class="font-semibold">
        {book.source.title} · {i.formatDateNamed(new Date(book.source.date))}
      </h3>
      <p>
        {t("checked")} ·{" "}
        {i.formatDate(new Date(book.checked), {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "UTC",
        })}{" "}
        UTC
      </p>
      {book.reopened && <p role="status">{t("reopened")}</p>}
      {book.history
        .slice()
        .reverse()
        .map((e, n) =>
          n === 0 ? (
            <HistoryTable key={e.at} evidence={e} i={i} />
          ) : (
            <details key={e.at}>
              <summary>
                {t("superseded")} · {i.formatDateNamed(new Date(e.finished))}
              </summary>
              <HistoryTable evidence={e} i={i} />
            </details>
          ),
        )}
    </section>
  );
}
/** Print only authorized structured actions, never private notes or question previews. */
export function printFollowUp(win: Window, view: Workspace, i: I18n) {
  const t = labels(i),
    doc = win.document;
  doc.title = t("title");
  doc.documentElement.lang = i.locale;
  const style = doc.createElement("style");
  style.textContent =
    "body{max-width:900px;margin:2em auto;font:10pt/1.5 system-ui;color:#172738}h1,h2{font-family:Georgia,serif}article{border-top:1px solid #abb6be;break-inside:avoid;padding:8pt 0}p{overflow-wrap:anywhere;margin:2pt 0}@page{margin:15mm}";
  doc.head.appendChild(style);
  render(
    <main>
      <h1>{t("title")}</h1>
      {view.books.map((b) => (
        <section key={b.receipt + b.source.assignment}>
          <h2>
            {b.source.title} · {i.formatDateNamed(new Date(b.source.date))}
          </h2>
          <p>
            {b.source.assignment} · {b.source.version} · {b.source.publish}
          </p>
          {b.reopened && <p>{t("reopened")}</p>}
          {b.tasks.map((task) => (
            <article key={task.id}>
              <strong>
                {task.question} · v{task.revision} · {t(task.decision)} · {t(status(task))}
              </strong>
              {task.entries.map((entry) => (
                <p key={entry.at}>
                  {t(entry.action)} · {view.members[entry.by] ?? entry.by} ·{" "}
                  {i.formatDateNamed(new Date(entry.at))}{" "}
                  {entry.owner &&
                    " · " + (view.members[entry.owner] ?? entry.owner) + " · " + entry.due}{" "}
                  {entry.replacement && " · v" + entry.replacement.revision}{" "}
                  {entry.target && " · " + entry.target.assessment + " · " + entry.target.placement}
                </p>
              ))}
            </article>
          ))}
        </section>
      ))}
    </main>,
    doc.body,
  );
  win.print();
}
