import { render } from "preact";
import { metrics, type Workspace } from "../lib/question_requests.ts";
import type { I18n } from "../lib/i18n/messages.ts";
export function reportRows(view: Workspace, i: I18n) {
  const d = view.detail;
  if (!d || !d.manager || !view.form) return [];
  const t = (key: string) => i.t("items.request." + key);
  const counts = metrics(d.slots);
  const date = new Date().toISOString();
  const name = (id: string) => view.members[id] ?? id;
  return [
    [
      "date",
      "exam",
      "form",
      "target",
      "original",
      "requested",
      "number",
      "writer",
      "reviewer",
      "due",
      "state",
      "revision",
      "decision",
      "decided",
      "placed",
    ].map(t),
    ...d.slots.map((s, index) => {
      const sub = s.attempts.at(-1);
      return [
        date,
        d.title,
        view.form?.id ?? "",
        d.target.outcomeTitle,
        String(d.slots.length),
        String(counts.requested),
        String(index + 1),
        name(s.writer),
        name(s.reviewer),
        s.due,
        t(s.stage),
        sub ? sub.itemId + " r" + sub.revision : "",
        sub?.decision ? t(sub.decision.kind) : s.bankState ? t(s.bankState) : "",
        sub?.decision?.at ?? s.bankDate ?? "",
        s.stage === "placed" ? (s.placements.at(-1) ?? "") : "",
      ];
    }),
  ];
}
export function csv(rows: string[][]) {
  return rows
    .map((row) =>
      row
        .map(
          (cell) => '"' + (/^[\s]*[=+@-]/.test(cell) ? "'" : "") + cell.replaceAll('"', '""') + '"',
        )
        .join(","),
    )
    .join("\r\n");
}
export function report(view: Workspace, i: I18n, win?: Window) {
  const rows = reportRows(view, i);
  if (!rows.length) {
    win?.close();
    return;
  }
  if (!win) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(["\ufeff" + csv(rows)], { type: "text/csv;charset=utf-8" }),
    );
    a.download = "question-requests.csv";
    a.click();
    URL.revokeObjectURL(a.href);
    return;
  }
  const doc = win.document;
  doc.title = i.t("items.request.report");
  doc.documentElement.lang = i.locale;
  const style = doc.createElement("style");
  style.textContent =
    "body{max-width:950px;margin:2em auto;color:#152833;font:10pt/1.45 system-ui}h1{font-family:Georgia,serif}article{border-top:1px solid #acb6bc;break-inside:avoid;padding:7pt 0}p{margin:2pt 0;overflow-wrap:anywhere}@page{margin:16mm}";
  doc.head.appendChild(style);
  render(
    <main>
      <h1>
        {doc.title} · {view.detail?.title}
      </h1>
      {rows[1].slice(0, 6).map((value, k) => (
        <p key={k}>
          <b>{rows[0][k]}</b> · {value}
        </p>
      ))}
      {rows.slice(1).map((row, n) => (
        <article key={n}>
          {row.slice(6).map(
            (v, k) =>
              v && (
                <span key={k}>
                  <b>{rows[0][k + 6]}</b> · {v}　
                </span>
              ),
          )}
        </article>
      ))}
    </main>,
    doc.body,
  );
  win.print();
}
