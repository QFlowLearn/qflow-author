import { useState } from "preact/hooks";
import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import BankQuestionPreview, {
  type BankPreviewContext,
} from "./assessment_builder/BankQuestionPreview.tsx";
import {
  coverage,
  contribution,
  itemPath,
  type Form,
  type Objective,
  type Program,
  type Packet,
} from "../lib/program_map.ts";
import { requestsHref } from "../lib/question_requests.ts";
import { reviewHref } from "../lib/exam_review.ts";
import { followUpHref } from "../lib/post_exam.ts";
import { formName, type Translate } from "./ProgramReport.tsx";
import type { Run } from "./ProgramSetup.tsx";
export function Detail({
  p,
  f,
  o,
  snapshot,
  run,
  t,
  preview,
  members,
}: {
  p: Program;
  f: Form;
  o: Objective;
  snapshot: Packet;
  run: Run;
  t: Translate;
  preview: BankPreviewContext;
  members: Record<string, string>;
}) {
  const [chosen, select] = useState<string[]>([]),
    [reason, explain] = useState(""),
    [kind, decide] = useState("confirm"),
    [active, open] = useState(""),
    [key, reveal] = useState(false),
    [filter, change] = useState("");
  const { mode } = snapshot.selection;
  const editable = mode === "draft" && !o.retired && !f.unavailable;
  const rows = f.uses.filter((u) => chosen.includes(u.placement));
  const exam = f.exam,
    objective = o.id;
  const gap = coverage(snapshot.forms, o.id, mode, p.requirements[o.id]).short;
  const e = f.evidence;
  return (
    <section class="space-y-4 border-t border-base-300 pt-4">
      <h3 class="text-lg font-semibold">{formName(f)}</h3>
      <p class="break-all text-sm">{f.reference}</p>
      {[...new Set(f.uses.flatMap((u) => (u.group ? [u.group.instance] : [])))].map((instance) => {
        const uses = f.uses.filter((u) => u.group?.instance === instance),
          g = uses[0].group!;
        const form = { ...f, uses };
        return (
          <p key={instance}>
            <strong>
              {g.title} · r{g.revision}
            </strong>{" "}
            ·{" "}
            {mode !== "scored" && (
              <>
                {coverage([form], null, mode).points ?? "—"} {t("points")} ·
              </>
            )}{" "}
            {o.title} {coverage([form], objective, mode).points ?? "—"} {t("points")}
          </p>
        );
      })}
      <nav class="flex flex-wrap gap-3 underline">
        <a href={reviewHref(exam)}>{t("review")}</a>
        <a href={"/assessments/" + exam + "?tool=assessment-plan"}>{t("bank")}</a>
        <a href={followUpHref(exam)}>{t("follow")}</a>
      </nav>
      {editable &&
        f.targets.map((a) => {
          const linked = f.links.some((l) => l.objective === objective && l.outcome === a.outcome);
          return (
            <div key={a.id} class="flex flex-wrap items-center gap-3">
              <label>
                <input
                  type="checkbox"
                  checked={linked}
                  onChange={() =>
                    run({ action: "link", exam, objective, outcome: a.outcome, include: !linked })
                  }
                />{" "}
                {t("link")} · {a.title}
              </label>
              <Button
                size="sm"
                href={
                  requestsHref(exam, a.id) +
                  "&" +
                  new URLSearchParams({
                    objective: [p.provider, p.version, o.id, o.code, o.title, o.description]
                      .filter(Boolean)
                      .join(" · "),
                    short: String(gap),
                  })
                }
              >
                {t("request")}
              </Button>
            </div>
          );
        })}
      {mode === "scored" && (
        <div role="status">
          {f.verified ? t("verified") : t("unavailable")} · {f.source} · {e && t(e.status)} ·{" "}
          {e?.at}
          {e?.counts && (
            <p>
              {Object.entries(e.counts)
                .map(([k, v]) => t(k) + " " + v)
                .join(" · ")}
            </p>
          )}
        </div>
      )}
      {f.unavailable ? (
        <p>{t("unavailable")}</p>
      ) : (
        <>
          {!!f.missing?.length && <p role="alert">{t("conflict")}</p>}
          <div class="flex flex-wrap gap-3">
            <label>
              {t("filter")}
              <Select value={filter} onChange={(e) => change(e.currentTarget.value)}>
                <option value="">—</option>
                {[
                  "included",
                  "pending",
                  "unmapped",
                  "pilot",
                  "stale",
                  "exact",
                  "labelOnly",
                  "unversioned",
                  "retired",
                  "legacy",
                  "excluded",
                  "missing",
                ].map((k) => (
                  <option key={k} value={k}>
                    {t(k)}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          {editable && (
            <div class="space-y-2 bg-base-200 p-4">
              <p aria-live="polite">
                {t("selection")} · {rows.map((u) => "#" + u.position + " r" + u.number).join(", ")}
              </p>
              <div class="flex flex-wrap items-end gap-3">
                <label>
                  {t("decision")}
                  <Select value={kind} onChange={(e) => decide(e.currentTarget.value)}>
                    {["confirm", "reject", "propose", "pilot", "score"].map((k) => (
                      <option key={k} value={k}>
                        {t(k)}
                      </option>
                    ))}
                  </Select>
                </label>
                <label class="grow">
                  {t("reason")}
                  <Input value={reason} onInput={(e) => explain(e.currentTarget.value)} />
                </label>
                <Button
                  variant="primary"
                  disabled={!rows.length || !reason.trim()}
                  onClick={() => {
                    run({
                      action: "map",
                      exam,
                      objective,
                      rows: rows.map(({ placement, revision }) => ({ placement, revision })),
                      reason,
                      kind,
                    });
                    select([]);
                    explain("");
                  }}
                >
                  {t("apply")}
                </Button>
              </div>
            </div>
          )}
          {f.uses.map((u) => {
            const state = contribution(f, u, o.id, mode);
            if (
              filter &&
              filter !== state &&
              !u.matchKinds?.includes(filter) &&
              !(filter === "stale" && u.stale)
            )
              return null;
            const id = u.placement;
            const history = p.decisions.filter((d) => d.exam === exam && d.placement === id);
            const item = e?.items.find((i) => i.href === itemPath(u));
            return (
              <article key={id} class="space-y-2 border-b border-base-300 py-3">
                <div class="flex flex-wrap items-center gap-3">
                  {editable && (
                    <input
                      aria-label={"#" + u.position + " r" + u.number}
                      type="checkbox"
                      checked={chosen.includes(id)}
                      onChange={(e) =>
                        select(
                          e.currentTarget.checked
                            ? [...chosen, id]
                            : chosen.filter((x) => x !== id),
                        )
                      }
                    />
                  )}
                  <button
                    type="button"
                    class="font-semibold underline"
                    aria-expanded={active === id}
                    onClick={() => {
                      open(active === id ? "" : id);
                      reveal(false);
                    }}
                  >
                    #{u.position} · {u.section} · r{u.number}
                  </button>
                  <span>
                    {u.points ?? "?"} {t("points")} ·{" "}
                    {t(f.missing?.includes(u.revision) ? "conflict" : state)} ·{" "}
                    {u.tags.map((tag) => tag.code).join(", ")}
                  </span>
                  {u.stale && t("stale")}
                  {u.matchKinds?.map((k) => (
                    <span key={k}>{t(k)}</span>
                  ))}
                  {!!u.legacy?.length && <span>{u.legacy.join(", ")}</span>}
                </div>
                {item && (
                  <p>
                    {t("possible")} {item.possible} · {t("learners")} {item.learners} ·{" "}
                    {t("excluded")} {item.excluded} ·{" "}
                    {item.revisions.map((r) => [r.action, r.status, r.date].join(" · ")).join(", ")}
                  </p>
                )}
                {active === id && (
                  <div class="space-y-3">
                    <p class="break-all text-sm">
                      {t("item")} {u.item} · {t("revision")} {u.revision}
                    </p>
                    <BankQuestionPreview
                      payload={preview.payload}
                      playerCatalog={preview.playerCatalog}
                      itemId={u.item}
                      revision={u.number}
                      hideAnswer={!key}
                    />
                    <Button onClick={() => reveal(!key)}>{t(key ? "hide" : "key")}</Button>
                    {history.map((d, n) => (
                      <p key={n}>
                        {[
                          d.revision,
                          d.objective,
                          t(d.kind),
                          members[d.by] ?? d.by,
                          d.at,
                          d.reason,
                        ].join(" · ")}
                      </p>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
