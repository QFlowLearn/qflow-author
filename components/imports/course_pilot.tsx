import { DepartmentMove } from "./department_move.tsx";
import type { I18n } from "../../lib/i18n/messages.ts";
import type { PilotWorkspace } from "../../lib/import/pilot_inventory.ts";
import type { MemberRecord } from "../../lib/services/memberships.ts";
type Review = Extract<PilotWorkspace, { stage: "review" }>;
type Label = (key: string) => string;
type Props = { view: PilotWorkspace; members: MemberRecord[]; i18n: I18n; url: URL };
const control = "ds-input block w-full";
function Setup({
  members,
  t,
  templates,
  url,
}: {
  members: MemberRecord[];
  t: Label;
  templates: Extract<PilotWorkspace, { stage: "setup" }>["templates"];
  url: URL;
}) {
  const previous = templates.find((p) => p.batch === url.searchParams.get("template"));
  const values: Record<string, string> = {
    course: previous?.course ?? "",
    categories: previous?.mapping.categories ?? "",
    framework: previous?.mapping.framework ?? "",
  };
  return (
    <details open={!!previous} class="border-y border-base-300 py-4">
      <summary class="cursor-pointer font-semibold">{t("start")}</summary>
      {templates.length > 0 && (
        <nav class="mt-4 flex flex-wrap gap-3 text-sm">
          {t("template")}
          {templates.map((p) => (
            <a key={p.batch} class="ds-link" href={"?template=" + p.batch}>
              {p.course}
            </a>
          ))}
        </nav>
      )}
      <form method="post" class="mt-4 grid gap-4 sm:grid-cols-2">
        {["course", "categories", "framework"].map((key) => (
          <label key={key}>
            {t(key)}
            <input
              class={control}
              name={key}
              value={values[key]}
              required
              maxLength={key === "course" ? 120 : 500}
            />
          </label>
        ))}
        <label>
          {t("steward")}
          <select
            class="ds-select block w-full"
            name="steward"
            value={previous?.mapping.steward ?? ""}
            required
          >
            <option value="" />
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName || m.email}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          class="ds-btn ds-btn-primary justify-self-start"
          name="action"
          value="pilot-start"
        >
          {t("start")}
        </button>
      </form>
    </details>
  );
}

function SignOff({ view, t }: { view: Review; t: Label }) {
  if (!view.samples.length) return <p class="text-sm">{t("publish")}</p>;
  return (
    <details>
      <summary class="cursor-pointer font-semibold">{t("sign")}</summary>
      <form method="post" class="mt-4 grid gap-3 sm:grid-cols-2">
        <label>
          {t("sign")}
          <select name="receipt" class="ds-select block w-full" required>
            {view.samples.map((s) => (
              <option key={s.receipt} value={s.receipt}>
                {s.title} · {s.version}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("reference")}
          <input name="reference" class={control} required maxLength={500} />
        </label>
        {["maximum", "displayed", "correct", "incorrect", "partial", "observed"].map((k) => (
          <label key={k}>
            {t(k)}
            <input
              class={control}
              type="number"
              step="any"
              min="0"
              name={k}
              required={k !== "partial" && k !== "observed"}
            />
          </label>
        ))}
        {["practice", "media", "exhibits", "privacy"].map((k) => (
          <label key={k} class="flex items-center gap-2 sm:col-span-2">
            <input type="checkbox" name={k} required />
            {t(k)}
          </label>
        ))}
        <button
          type="submit"
          class="ds-btn ds-btn-primary justify-self-start"
          name="action"
          value="pilot-sign"
        >
          {t("sign")}
        </button>
      </form>
    </details>
  );
}

function Row({ row: r, t, open }: { row: Review["records"][number]; t: Label; open: boolean }) {
  return (
    <li class="space-y-1 py-3 text-sm break-words">
      <div class="flex flex-wrap justify-between gap-2">
        <strong>
          {r.filename} · {r.identifier} · {r.title}
        </strong>
        <a
          class="ds-link"
          href={`/imports/${r.run}?page=${Math.ceil(r.position / 50)}#item-${r.id}`}
        >
          {t("review")}
        </a>
      </div>
      <p>
        {[
          r.stable,
          r.category,
          r.objective,
          r.conflict ? t("conflict") : null,
          r.candidate?.course,
          ...(r.affected ?? []),
          r.href,
          r.type,
          r.scoring,
          ...r.categories,
          t(r.outcome),
          t(r.change),
          r.duplicate ? t("duplicates") : null,
          r.candidate?.localEdit ? t("local") : null,
          ...r.warnings,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p>
        {[t(r.choice ?? r.decision), r.reason, r.revision ?? r.candidate?.revision]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {open && (!r.revision || r.choice === "reuse") && (
        <form method="post" class="flex flex-wrap gap-2">
          <input type="hidden" name="item" value={r.id} />
          <input type="hidden" name="revision" value={r.candidate?.revision ?? ""} />
          <select
            name="choice"
            required
            class="ds-select ds-select-sm max-w-full"
            aria-label={t("decision")}
          >
            <option value="" disabled selected>
              {t("decision")}
            </option>
            {r.canReuse && r.readiness !== "blocked" && <option value="reuse">{t("reuse")}</option>}
            {r.duplicate && r.readiness !== "blocked" && <option value="copy">{t("copy")}</option>}
            <option value="defer">{t("defer")}</option>
            <option value="exclude">{t("exclude")}</option>
          </select>
          <input
            name="reason"
            required
            maxLength={500}
            class="ds-input ds-input-sm grow"
            placeholder={t("reason")}
            aria-label={t("reason")}
          />
          <button type="submit" class="ds-btn ds-btn-sm" name="action" value="pilot-decide">
            {t("save")}
          </button>
        </form>
      )}
    </li>
  );
}
function Ledger({ view, t, url, open }: { view: Review; t: Label; url: URL; open: boolean }) {
  const filter = url.searchParams.get("cause");
  const records = filter
    ? view.records.filter(
        (r) =>
          r.warnings.includes(filter) ||
          (filter === "duplicates" && r.duplicate) ||
          (filter === "outstanding" && r.outstanding),
      )
    : view.records;
  const page = Math.min(
    Math.max(1, Math.floor(Number(url.searchParams.get("ledger"))) || 1),
    Math.max(1, Math.ceil(records.length / 20)),
  );
  const href = (n: number) =>
    "?" + new URLSearchParams({ ledger: String(n), cause: filter ?? "" }) + "#ledger";
  return (
    <details id="ledger" open={url.searchParams.has("ledger")}>
      <summary class="cursor-pointer font-semibold">
        {t("all")} ({records.length})
      </summary>
      <div class="my-3 flex flex-wrap gap-4">
        {["all", "duplicates", "outstanding"].map((k) => (
          <a key={k} class="ds-link" href={`?ledger=1&cause=${k === "all" ? "" : k}#ledger`}>
            {t(k)}
          </a>
        ))}
      </div>
      {view.exceptions.map((e) => (
        <p key={e.code} class="mb-2 text-sm">
          <a
            class="ds-link font-medium"
            href={`?ledger=1&cause=${encodeURIComponent(e.code)}#ledger`}
          >
            {e.title} ({e.count})
          </a>{" "}
          · {e.meaning} {e.reviewAction}
        </p>
      ))}
      <ul class="divide-y divide-base-300">
        {records.slice((page - 1) * 20, page * 20).map((r) => (
          <Row
            key={r.id}
            row={r}
            t={t}
            open={
              open && view.packages.some((p) => p.run === r.run && p.execution._tag === "Analyzed")
            }
          />
        ))}
      </ul>
      <div class="flex gap-4">
        {page > 1 && (
          <a class="ds-link" href={href(page - 1)}>
            {t("previous")}
          </a>
        )}
        {page * 20 < records.length && (
          <a class="ds-link" href={href(page + 1)}>
            {t("next")}
          </a>
        )}
      </div>
    </details>
  );
}
export function CoursePilot({ view, members, i18n, url }: Props) {
  const t = (key: string) => {
    if (key === "pending") return i18n.t("imports.report.pending");
    if (key === "accepted") return i18n.t("imports.report.accepted");
    if (key === "rejected") return i18n.t("imports.report.decisionRejected");
    return i18n.t("imports.pilot." + key);
  };
  if (view.stage === "setup")
    return <Setup members={members} t={t} templates={view.templates} url={url} />;
  const { pilot: p } = view;
  const open = !p.withdrawn_at && !p.signed_at;
  const steward = members.find((m) => m.userId === p.mapping.steward);
  return (
    <section class="space-y-4 [overflow-wrap:anywhere] border-y border-base-300 py-5">
      <div class="flex flex-wrap justify-between gap-3">
        <h2 class="text-xl font-semibold">{p.course}</h2>
        <a href="?manifest=1" class="ds-link">
          {t("manifest")}
        </a>
      </div>
      <p class="text-sm">
        {[
          steward?.displayName || steward?.email || p.mapping.steward,
          p.mapping.categories,
          p.mapping.framework,
        ].join(" · ")}
      </p>
      <dl class="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {Object.entries(view.totals).map(([key, value]) => (
          <div key={key}>
            <dt class="text-sm">{t(key)}</dt>
            <dd class="text-xl font-semibold tabular-nums">{i18n.formatNumber(value)}</dd>
          </div>
        ))}
      </dl>
      <DepartmentMove view={view} t={t} open={url.searchParams.has("department")} />
      <Ledger view={view} t={t} url={url} open={open && !view.move?.baseline} />
      {open && view.move ? null : open ? (
        <SignOff view={view} t={t} />
      ) : (
        <strong>
          {p.withdrawn_at ? t("withdrawn") : t("signed")} · {p.withdrawn_at ?? p.signed_at}
        </strong>
      )}
      {open && !view.move && !view.started && (
        <form method="post">
          <button
            type="submit"
            class="ds-btn ds-btn-sm ds-btn-ghost"
            name="action"
            value="pilot-withdraw"
          >
            {t("withdraw")}
          </button>
        </form>
      )}
    </section>
  );
}
