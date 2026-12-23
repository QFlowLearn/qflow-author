import { render } from "preact";
import {
  breadcrumb,
  contribution,
  coverage,
  itemPath,
  csv,
  type Packet,
  type Form,
  type Objective,
} from "../lib/program_map.ts";
export type Translate = (s: string) => string;
export function measure(p: Packet, o: Objective, forms: Form[], t: Translate, overall = false) {
  const rule = overall ? p.requirements[o.id] : undefined;
  const c = coverage(forms, o.id, p.selection.mode, rule);
  if (p.requirements[o.id]?.external) return t("external");
  if (c.status === "unavailable") return t(c.status);
  const n = (x: number, max?: number | null) => String(x) + (max != null ? " / " + max : "");
  return [
    n(c.questions, rule?.questions) + " " + t("questions"),
    c.placements + " " + t("placements"),
    (c.points ?? "?") + " " + t("points"),
    ...(overall ? [n(c.exams, rule?.exams) + " " + t("exams")] : []),
    t(c.status),
    c.repeat ? t("repeat") : "",
    c.pending ? c.pending + " " + t("pending") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export const formName = (f: Form) => [f.course, f.family, f.title].join(" / ");
export function overall(p: Packet, forms: Form[], t: Translate) {
  const c = coverage(forms, null, p.selection.mode);
  if (c.status === "unavailable") return t("unavailable");
  return [
    c.questions + " " + t("questions"),
    c.placements + " " + t("placements"),
    (c.points ?? "?") + " " + t("points"),
  ].join(" · ");
}
export function observations(p: Packet, f: Form, t: Translate) {
  const s = p.selection,
    e = f.evidence;
  if (!e) return "";
  return [
    formName(f),
    f.source,
    e.at,
    t(e.status),
    t(s.policy),
    s.from,
    s.to,
    ...Object.entries(e.counts ?? {}).map(([k, v]) => t(k) + " " + v),
  ].join(" · ");
}
export function reportRows(p: Packet, t: Translate) {
  const info = [p.name, p.provider, p.version, p.period, p.at, p.id, t(p.selection.mode)];
  const header = [
    "name",
    "provider",
    "version",
    "period",
    "date",
    "packet",
    "mode",
    "id",
    "objective",
    "total",
    "owner",
    "reference",
    "task",
    "due",
    "course",
    "receipt",
    "scored",
    "coverage",
    "position",
    "section",
    "item",
    "revision",
    "placement",
    "points",
    "state",
    "identity",
    "correction",
    "totalForm",
  ].map(t);
  const rows = [header];
  for (const o of p.objectives) {
    if (p.selection.mode === "scored" && p.selection.objective !== o.id) continue;
    const r = p.requirements[o.id];
    const base = [
      ...info,
      o.id,
      breadcrumb(p.objectives, o),
      measure(p, o, p.forms, t, true),
      r?.owner ?? "",
      r?.reference ?? "",
      r?.action ?? "",
      r?.due ?? "",
    ];
    for (const f of p.forms) {
      const form = [
        ...base,
        formName(f),
        f.reference,
        observations(p, f, t),
        measure(p, o, [f], t),
      ];
      const uses = f.uses.filter(
        (u) =>
          u.tags.some((a) => a.id === o.id) ||
          u.suggested.includes(o.id) ||
          f.missing?.includes(u.revision),
      );
      if (!uses.length)
        rows.push([...form, ...Array<string>(header.length - form.length).fill("")]);
      for (const u of uses) {
        const scored = f.evidence?.items.find((i) => i.href === itemPath(u));
        const points =
          p.selection.mode === "scored"
            ? scored?.learners
              ? scored.possible / scored.learners
              : scored?.excluded
                ? 0
                : null
            : u.points;
        rows.push([
          ...form,
          String(u.position),
          u.section,
          u.item,
          u.revision,
          u.placement,
          String(points ?? "?"),
          t(
            f.missing?.includes(u.revision)
              ? "conflict"
              : contribution(f, u, o.id, p.selection.mode),
          ),
          u.tags.find((a) => a.id === o.id)?.key ?? "",
          scored?.revisions.map((r) => [r.date, r.action, r.status].join(" ")).join(", ") ?? "",
          p.selection.mode === "scored" ? "" : overall(p, [f], t),
        ]);
      }
    }
  }
  return rows;
}
export function download(text: string, file: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function report(p: Packet, t: Translate, win?: Window) {
  const [header, ...rows] = reportRows(p, t);
  if (!win) {
    download(csv([header, ...rows]), "program-" + p.id + ".csv");
    return;
  }
  win.document.title = p.name + " · " + p.period;
  render(
    <main>
      <style>{`@page{size:landscape;margin:14mm}body{font:10pt/1.4 system-ui;color:#142c42}h1{font:26pt Georgia;margin:0}h2{font-size:13pt;margin-top:24pt;break-after:avoid}th,td{padding:6pt;text-align:left;vertical-align:top;border-bottom:1px solid #ccd4dc;overflow-wrap:anywhere}th{background:#eef3f6}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:9pt}tr{break-inside:avoid}small{font-size:8pt}`}</style>
      <h1>
        {p.name} · {p.period}
      </h1>
      <p>
        {p.provider} · {p.version} · {t(p.selection.mode)} · {p.at}
      </p>
      <small>
        {t("packet")} {p.id}
      </small>
      <p>{t("rules")}</p>
      {p.forms.map((f) => (
        <p key={f.exam}>
          <strong>{formName(f)}</strong> · {f.reference} <small>{observations(p, f, t)}</small>
        </p>
      ))}
      <table>
        <thead>
          <tr>
            <th scope="col">{t("objective")}</th>
            {p.forms.map((f) => (
              <th scope="col" key={f.exam}>
                {formName(f)}
              </th>
            ))}
            <th scope="col">{t("total")}</th>
          </tr>
        </thead>
        <tbody>
          {p.objectives.map((o) => (
            <tr key={o.id}>
              <th scope="row">{breadcrumb(p.objectives, o)}</th>
              {p.forms.map((f) => (
                <td key={f.exam}>{measure(p, o, [f], t)}</td>
              ))}
              <td>{measure(p, o, p.forms, t, true)}</td>
            </tr>
          ))}
        </tbody>
        {p.selection.mode !== "scored" && (
          <tfoot>
            <tr>
              <th scope="row">{t("totalForm")}</th>
              {p.forms.map((f) => (
                <td key={f.exam}>{overall(p, [f], t)}</td>
              ))}
              <td>{overall(p, p.forms, t)}</td>
            </tr>
          </tfoot>
        )}
      </table>
      {p.objectives.map((o) => {
        const r = p.requirements[o.id];
        return (
          <section key={o.id}>
            <h2>
              {o.code} · {o.title}
            </h2>
            <p>{[r?.owner, r?.reference, r?.action, r?.due].filter(Boolean).join(" · ")}</p>
            <table>
              <thead>
                <tr>
                  {[14, 18, 19, 20, 21, 23, 24, ...(p.selection.mode === "scored" ? [26] : [])]
                    .map((n) => header[n])
                    .map((h) => (
                      <th scope="col" key={h}>
                        {h}
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {rows
                  .filter((row) => row[7] === o.id)
                  .map((row, n) => (
                    <tr key={n}>
                      {[14, 18, 19, 20, 21, 23, 24, ...(p.selection.mode === "scored" ? [26] : [])]
                        .map((index) => row[index])
                        .map((v, j) => (
                          <td key={j}>{v}</td>
                        ))}
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        );
      })}
    </main>,
    win.document.body,
  );
  win.print();
}
