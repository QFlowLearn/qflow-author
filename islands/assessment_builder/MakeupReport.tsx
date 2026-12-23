import { useMemo } from "preact/hooks";
import { render } from "preact";
import { type MakeupView, compareMakeup, type Candidate } from "../../lib/assessment_makeup.ts";
import type { I18n } from "../../lib/i18n/messages.ts";
import { targetLabel } from "./BankQuestionChooser.tsx";

export function formatPoints(i: I18n, n: number | null) {
  return n === null
    ? i.t("imports.blueprint.unknownPoints")
    : i.formatNumber(n, { maximumFractionDigits: 10 });
}
export function dateLabel(i: I18n, date: string) {
  return i.formatDate(new Date(date), { dateStyle: "medium", timeStyle: "short" }) + " UTC";
}
export function MakeupReport({
  view,
  i,
  choices,
  select,
  printing = false,
}: {
  view: MakeupView;
  i: I18n;
  choices?: ReadonlyMap<string, Candidate>;
  select?: (id: string) => void;
  printing?: boolean;
}) {
  const old = useMemo(() => compareMakeup(view), [view]);
  const c = useMemo(() => (choices ? compareMakeup(view, choices) : old), [view, choices, old]);
  const change = (a: string | number, b: string | number) => (a === b ? b : a + " → " + b);
  const pts = (v: number | null) => formatPoints(i, v);
  const status = {
    shared: i.t("imports.makeup.shared"),
    unchecked: i.t("imports.makeup.unchecked"),
    distinct: i.t("imports.makeup.distinct"),
  };
  return (
    <section class="space-y-3">
      <h2 class="text-lg font-semibold">{view.current.title}</h2>
      {(view.reference.slots.some((s) => s.groupId) || c.rows.some((r) => r.groupId)) && (
        <p>
          {i.t("imports.makeup.shared")} · {c.reusedQuestions} / {c.rows.length}{" "}
          {i.t("imports.blueprint.count")} · {c.reusedGroups} {i.t("imports.group.open")} ·{" "}
          {c.reusedExhibits} {i.t("imports.group.reused")}
        </p>
      )}
      <p>
        {i.t("imports.makeup.source", {
          title: view.reference.title,
          date: dateLabel(i, view.reference.updatedAt),
        })}
      </p>
      <p role="status" class="border-y border-base-300 py-3 font-medium tabular-nums">
        {i.t("imports.makeup.stats", {
          count: c.rows.length,
          points: pts(c.points),
          shared: c.shared,
          approved: c.approved,
          unchecked: c.unchecked,
          repeated: c.repeated,
        })}
      </p>
      {choices && (
        <p>
          {i.t("imports.makeup.statsBefore", {
            points: pts(old.points),
            shared: old.shared,
            unchecked: old.unchecked,
          })}
        </p>
      )}
      {view.current.blueprint.outcomes.map((outcome) => {
        const group = c.targets.filter((t) => t.outcomeId === outcome.id);
        if (group.length < 2) return null;
        const total = group.reduce((n, t) => n + t.actual, 0);
        const required = group.reduce((n, t) => n + t.count, 0);
        const label = outcome.title + " · " + total + "/" + required;
        if (!select) return <p key={outcome.id}>{label}</p>;
        return (
          <details key={outcome.id}>
            <summary class="cursor-pointer font-semibold">{label}</summary>
            {group.map((t) => (
              <button
                type="button"
                key={t.id}
                class="block py-1 underline"
                onClick={() => select(t.id)}
              >
                {targetLabel(i, t)} · {t.actual}/{t.count}
              </button>
            ))}
          </details>
        );
      })}
      <div class="overflow-x-auto">
        <table class="ds-table ds-table-sm w-full tabular-nums">
          <thead>
            <tr>
              <th rowSpan={2} scope="col">
                {i.t("imports.makeup.target")}
              </th>
              <th rowSpan={2} scope="col">
                {i.t("imports.makeup.required")}
              </th>
              <th colSpan={2} scope="colgroup">
                {i.t("imports.makeup.original")}
              </th>
              <th colSpan={2} scope="colgroup">
                {i.t("imports.makeup.open")}
              </th>
              <th rowSpan={2} scope="col">
                {i.t("imports.makeup.shared")}
              </th>
            </tr>
            <tr>
              <th scope="col">{i.t("imports.blueprint.count")}</th>
              <th scope="col">{i.t("imports.blueprint.points")}</th>
              <th scope="col">{i.t("imports.blueprint.count")}</th>
              <th scope="col">{i.t("imports.blueprint.points")}</th>
            </tr>
          </thead>
          <tbody>
            {c.targets.map((t, index) => {
              const label = targetLabel(i, t);
              const prev = old.targets[index];
              return (
                <tr key={t.id}>
                  <td>
                    {select ? (
                      <button
                        type="button"
                        class="text-left font-medium underline underline-offset-4"
                        onClick={() => select(t.id)}
                      >
                        {label}
                      </button>
                    ) : (
                      label
                    )}
                    {t.changed && (
                      <p>
                        {i.t("imports.makeup.changed")} {t.source && targetLabel(i, t.source)}
                      </p>
                    )}
                  </td>
                  <td>{t.count}</td>
                  <td class={t.source?.remaining || t.source?.excess ? "font-bold" : ""}>
                    {t.source ? t.source.actual + " / " + t.source.count : "—"}
                  </td>
                  <td>{t.source ? pts(t.sourcePoints) : "—"}</td>
                  <td class={t.remaining || t.excess ? "font-bold" : ""}>
                    {change(prev.actual, t.actual)} / {t.count}
                  </td>
                  <td class={t.points !== t.sourcePoints ? "font-bold" : ""}>
                    {change(pts(prev.points), pts(t.points))}
                  </td>
                  <td>{change(prev.shared, t.shared)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th>{i.t("imports.makeup.total")}</th>
              <td>{c.coverage.expected}</td>
              <td>{view.reference.slots.length}</td>
              <td>{pts(c.sourcePoints)}</td>
              <td>{c.rows.length}</td>
              <td>{change(pts(old.points), pts(c.points))}</td>
              <td>{change(old.shared, c.shared)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {c.removed.map((t) => (
        <p key={t.id}>
          {i.t("imports.makeup.removed")} {targetLabel(i, t)} · {t.actual}/{t.count}
        </p>
      ))}
      {[c.before, c.coverage].map(
        (a, index) =>
          a.unassigned + a.unknownTarget + a.incompatibleQuestionType > 0 && (
            <p key={index}>
              {index ? view.current.title : view.reference.title} ·{" "}
              {i.t("imports.blueprint.exceptions", {
                unassigned: a.unassigned,
                invalid: a.unknownTarget,
                wrong: a.incompatibleQuestionType,
              })}
            </p>
          ),
      )}
      {c.unchecked > 0 && <p>{i.t("imports.makeup.manual")}</p>}
      {printing && (
        <>
          <h3>{i.t("imports.makeup.review")}</h3>
          {c.rows
            .filter(
              (r) =>
                r.status !== "distinct" ||
                r.repeated ||
                !c.targets.some((t) => t.matched.includes(r)),
            )
            .map((r) => (
              <article key={r.id}>
                <strong>
                  #{r.number} · {r.section} · v{r.revision} · {status[r.status]}{" "}
                  {r.repeated && i.t("imports.makeup.repeat")}
                </strong>
                <p>
                  {c.targets.find((t) => t.matched.includes(r))?.outcomeTitle ?? "—"} ·{" "}
                  {r.revisionId}
                </p>
                {r.review && (
                  <p>
                    {r.review.kind === "shared"
                      ? i.t("imports.makeup.approved")
                      : i.t("imports.makeup.reviewed")}{" "}
                    · {r.review.reason} · {r.review.actor} · {dateLabel(i, r.review.at)}
                  </p>
                )}
              </article>
            ))}
        </>
      )}
    </section>
  );
}

/** Render a separate faculty document. The builder and question previews never enter its DOM. */
export function printMakeup(win: Window, view: MakeupView, i: I18n) {
  const doc = win.document;
  doc.documentElement.lang = i.locale;
  doc.title = view.current.title;
  const style = doc.createElement("style");
  style.textContent =
    "body{font:10pt/1.45 system-ui;color:#172738;max-width:900px;margin:2em auto}h2{font-size:20pt;margin:0}table{width:100%;border-collapse:collapse;text-align:left}th,td,article{padding:7pt 4pt;border-bottom:1px solid #abb6be}article,tr{break-inside:avoid}article p{margin:2pt 0}thead,tfoot{font-weight:600;background:#eef1f5}tfoot{display:table-row-group}p{overflow-wrap:anywhere}@page{margin:16mm}";
  doc.head.appendChild(style);
  render(<MakeupReport view={view} i={i} printing />, doc.body);
  win.print();
}
