import { Preview } from "./FollowUp.tsx";
import { useI18n } from "../lib/i18n/context.tsx";
import {
  type Edition,
  type Round,
  type Proposal,
  statistics,
  attainable,
  scopes,
  boundary,
  maximum,
} from "../lib/passing_standard.ts";
import Button from "../components/ui/Button.tsx";

export function useLabels() {
  const i = useI18n();
  return {
    t: (k: string) => i.t("items.standard." + k),
    fmt: (x: number) => x.toLocaleString(i.locale, { maximumFractionDigits: 14 }),
    date: (s: string) => new Date(s).toLocaleString(i.locale),
  };
}
export function RoundTable({ round }: { round: Round }) {
  const { t, fmt } = useLabels(),
    { rows, total } = statistics(round);
  return (
    <div>
      <p>{round.description}</p>
      <p>
        {t("calibration")} · {round.calibration}
      </p>
      <p>
        {t("quorum")} · {round.minimum} / {round.judges.length}
      </p>
      <p>{round.discussion}</p>
      <table class="w-full text-sm">
        <thead>
          <tr>
            {["question", "distribution", "points", "contribution"].map((x) => (
              <th key={x} class="text-left" scope="col">
                {t(x)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={n} class="border-b">
              <th class="py-2 text-left font-normal" scope="row">
                {n + 1}. {round.form.slots[n].title}
              </th>
              <td>{r.values.sort((a, b) => a - b).join(", ")} %</td>
              <td>{round.form.slots[n].points}</td>
              <td>{r.points === null ? "—" : fmt(r.points)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="py-3 font-semibold">
        {t("recommend")} · {total === null ? "—" : fmt(total)}
      </p>
    </div>
  );
}
export function Wording({ proposal: p }: { proposal: Proposal }) {
  const { t, fmt } = useLabels(),
    options = scopes(p.form);
  return (
    <div class="space-y-2">
      <p>{t("scope")}</p>
      {p.rules.map((r) => {
        const o = options.find((s) => s.scope === r.scope)!,
          max = maximum(p.form, o),
          first = attainable(p.form, o, boundary(r, max));
        return (
          <p key={r.scope} class="font-semibold">
            {r.scope === "overall" ? t("overall") : o.label} ≥ {fmt(Number(r.value))}
            {r.unit === "percent" ? "%" : " " + t("points")} · {fmt(boundary(r, max))} / {fmt(max)}
            {first !== null && (
              <span class="block font-normal">
                {t("attainable")} · {fmt(first)}
              </span>
            )}
          </p>
        );
      })}
      <p>{p.reason}</p>
      <Preview
        rules={p.rules}
        form={p.form}
        edition={"edition" in p ? String(p.edition) : undefined}
        staff
      />
    </div>
  );
}
function download(e: Edition, head: string[]) {
  const options = scopes(e.form),
    round = e.panel ? e.rounds.at(-1) : undefined,
    rows = round ? statistics(round).rows : [];
  const data = [
    head,
    ...e.form.slots.map((s, n) => [
      e.edition,
      n + 1,
      s.title,
      s.revision,
      s.points,
      rows[n]?.mean,
      rows[n]?.points,
      ...e.rules.map((r) =>
        options.find((o) => o.scope === r.scope)?.members.includes(n)
          ? r.value + (r.unit === "percent" ? "%" : "")
          : "",
      ),
    ]),
  ];
  const csv = data
    .map((row) =>
      row
        .map(
          (x) =>
            '"' +
            String(x ?? "")
              .replace(/^([\s]*[=+@-])/, "'$1")
              .replaceAll('"', '""') +
            '"',
        )
        .join(","),
    )
    .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = "standard-" + e.edition + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function RecordSheet({ edition: e, appendix }: { edition: Edition; appendix: boolean }) {
  const { t, date } = useLabels();
  const options = scopes(e.form);
  return (
    <section class="space-y-4">
      <div class="flex flex-wrap gap-2 print:hidden">
        <Button onClick={() => window.print()}>{t("print")}</Button>
        <Button
          onClick={() =>
            download(e, [
              t("record"),
              "#",
              t("question"),
              "Rev.",
              t("points"),
              "%",
              t("contribution"),
              ...e.rules.map((r) => options.find((o) => o.scope === r.scope)!.label),
            ])
          }
        >
          CSV
        </Button>
      </div>
      <article class="standard-sheet space-y-4 border-t-4 border-primary pt-4">
        <h2 class="text-2xl font-semibold">
          {e.form.title} · {t("record")}
        </h2>
        <p class="text-xs">
          {e.edition} · {e.form.id} · {e.signature}
        </p>
        <Wording proposal={e} />
        {e.panel && (
          <p>
            {t("use")} · {t("panel")} {e.rounds.length}
          </p>
        )}
        <p>
          {t("proposed")} · {e.names[e.author]} · {date(e.at)}
          <br />
          {t("approved")} · {e.names[e.approver]} · {date(e.approved)}
        </p>
        {e.rounds.map(
          (r, n) =>
            r.closed && (
              <section key={n}>
                <h3 class="font-semibold">
                  {t("panel")} {n + 1} · {date(r.closed)}
                </h3>
                <RoundTable round={r} />
              </section>
            ),
        )}
        <ol>
          {e.form.slots.map((s, n) => (
            <li key={s.id} class="border-b py-1">
              {n + 1}. {s.title} · r{s.revision} · {s.points} {t("points")} ·{" "}
              {options
                .filter(
                  (o) =>
                    o.scope !== "overall" &&
                    o.members.includes(n) &&
                    e.rules.some((r) => r.scope === o.scope),
                )
                .map((o) => o.label)
                .join(", ")}
            </li>
          ))}
        </ol>
      </article>
      {appendix && e.rounds.length > 0 && (
        <details class="print:hidden">
          <summary>{t("appendix")}</summary>
          {e.rounds.map((r, i) =>
            r.judges.map((j) => (
              <div key={j}>
                <strong>
                  {i + 1} · {e.names[j]}
                </strong>
                {r.form.slots.map((s, n) => {
                  const v = r.ratings[j]?.[s.id];
                  return (
                    <p key={s.id}>
                      {n + 1}. {v?.conflict ? t("conflict") : (v?.value ?? "—")} · {v?.note}{" "}
                      {v && date(v.at)}
                    </p>
                  );
                })}
              </div>
            )),
          )}
        </details>
      )}
    </section>
  );
}
