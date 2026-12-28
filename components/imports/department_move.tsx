import type { PilotWorkspace } from "../../lib/import/pilot_inventory.ts";
import { checks, dispositions } from "../../lib/import/department_contract.ts";
type View = Extract<PilotWorkspace, { stage: "review" }>;
const input = "ds-input block w-full";
const grid = "mt-4 grid gap-3 sm:grid-cols-2";
export function DepartmentMove({
  view: v,
  t,
  open,
}: {
  view: View;
  t: (key: string) => string;
  open: boolean;
}) {
  const m = v.move;
  const button = (key: string) => (
    <button
      type="submit"
      class="ds-btn ds-btn-sm justify-self-start"
      name="action"
      value={"move-" + key}
    >
      {t(key === "withdraw" ? "withdrawMove" : key)}
    </button>
  );
  if (!m)
    return v.pilot.signed_at || v.pilot.withdrawn_at ? null : (
      <details open={open}>
        <summary class="cursor-pointer font-semibold">{t("configure")}</summary>
        <form method="post" encType="multipart/form-data" class={grid}>
          {["department", "source", "version", "identifier"].map((k) => (
            <label key={k}>
              {t(k)}
              <input class={input} name={k} required maxLength={120} />
            </label>
          ))}
          <label>
            {t("extent")}
            <select name="extent" class="ds-select block w-full">
              <option value="partial">{t("part")}</option>
              <option value="full">{t("full")}</option>
            </select>
          </label>
          {v.templates.length > 0 && (
            <label>
              {t("template")}
              <select name="template" class="ds-select block w-full">
                <option value="">—</option>
                {v.templates.map((r) => (
                  <option key={r.batch} value={r.batch}>
                    {r.department} · {r.course} · {r.batch.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label class="sm:col-span-2">
            {t("contract")}
            <input
              type="file"
              accept=".json,application/json"
              class="block w-full"
              name="contract"
            />
          </label>
          <a class="ds-link" href="?department=template">
            {t("blankTemplate")}
          </a>
          {button("configure")}
        </form>
      </details>
    );
  const course = v.department.find((x) => x.batch === v.batch)!;
  const closed = !!course.decisions.length || !!v.pilot.withdrawn_at;
  const totals = dispositions(v.records);
  const links = new Map<string, number>();
  for (const r of v.records)
    if (r.canReuse && !r.choice && !r.revision && r.decision === "pending")
      links.set(r.run, (links.get(r.run) ?? 0) + 1);
  return (
    <details id="department" open={open} class="border-y border-base-300 py-4">
      <summary class="cursor-pointer font-semibold">
        {m.department} · {t("cutover")}
      </summary>
      <div class="mt-4 space-y-4">
        <a class="ds-link" href="?department=manifest">
          {t("download")}
        </a>
        <ul>
          {v.department.map((d) => (
            <li key={d.batch}>
              <a class="ds-link" href={"/imports/batches/" + d.batch + "?department=1#department"}>
                {d.course} · {new Date(d.started).toISOString().slice(0, 10)} · {d.owner}
              </a>{" "}
              ·{" "}
              {t(
                d.current
                  ? "active"
                  : d.withdrawn
                    ? "withdrawn"
                    : d.decisions[0]?.action === "restore"
                      ? "restore"
                      : d.totals
                        ? "frozen"
                        : "review",
              )}
            </li>
          ))}
        </ul>
        <p>
          {Object.entries(totals)
            .map(([k, n]) => t(k) + " " + n)
            .join(" · ")}
        </p>
        <p>
          {t("omitted")} {v.delta?.omitted.length} · {t("retired")} {m.contract.retired.length}
        </p>
        {v.delta?.retiredImpacts.map((x) => (
          <p key={x.id}>
            {x.id} · {x.exams.join(" · ")}
          </p>
        ))}
        <details>
          <summary>
            {m.contract.source} · {m.contract.version}
          </summary>
          <p>
            {t("unavailable")} · {m.contract.unavailable.map((f) => t(f.field)).join(", ") || "—"}
          </p>
          {v.structure.map((s) => (
            <div key={s.run}>
              <strong>{v.packages.find((p) => p.run === s.run)?.filename}</strong>
              {s.groups.map((g) => (
                <p key={g.id}>
                  {g.title} · {g.hrefs.length}
                </p>
              ))}
              {s.stages.map((stage) => (
                <p key={stage.id} class="break-words">
                  {[
                    stage.title,
                    stage.navigation,
                    stage.submission,
                    stage.feedback,
                    stage.order.join(" → "),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ))}
            </div>
          ))}
          {m.contract.exams.map((e) => (
            <p key={e.name}>
              {e.name} · {e.members.join(" → ")} ·{" "}
              {Object.entries(e.settings)
                .map(([k, v]) => k + " " + v)
                .join(" · ")}
            </p>
          ))}
          {m.contract.files.map((f) => (
            <p key={f.name}>
              {f.name} · {f.reason} · {t("unknown")}
            </p>
          ))}
          <p>
            {t("history")} · {m.contract.history.length}
          </p>
        </details>
        {m.contract.losses.map((l, i) => (
          <p key={i}>
            {t(l.field === "partial" ? "partialCheck" : l.field)} · {l.detail} · {l.repair} ·{" "}
            {l.resolution ?? t("pending")}
          </p>
        ))}
        {!closed && !m.baseline && (
          <>
            {v.packages
              .filter((p) => links.has(p.run))
              .map((p) => (
                <form class="flex flex-wrap items-center gap-2" key={p.run} method="post">
                  <input type="hidden" name="run" value={p.run} />
                  {p.filename} · {links.get(p.run)} {button("link")}
                </form>
              ))}
            <form method="post">{button("freeze")}</form>
          </>
        )}
        {m.frozen_at && (
          <p>
            {t("frozen")} · {String(m.frozen_at)}
          </p>
        )}
        {m.verified_at && (
          <p>
            {t("verify")} · {String(m.verified_at)}
          </p>
        )}
        {m.baseline && !closed && !v.samples.length && <p>{t("publish")}</p>}
        {m.baseline && !closed && v.samples.length > 0 && (
          <form class={grid} encType="multipart/form-data" method="post">
            <label class="sm:col-span-2">
              {t("sample")}
              <select name="receipt" class="ds-select block w-full" required>
                {v.samples.map((s) => (
                  <option key={s.receipt} value={s.receipt}>
                    {s.title} · {s.version}
                  </option>
                ))}
              </select>
            </label>
            <label class="sm:col-span-2">
              {t("sheet")}
              <input
                type="file"
                accept=".json,application/json"
                class="block w-full"
                name="sheet"
                required
              />
            </label>
            <div>
              {v.samples.map((s) => (
                <a
                  key={s.receipt}
                  class="ds-link block"
                  href={"?department=template&receipt=" + encodeURIComponent(s.receipt)}
                >
                  {t("blankTemplate")} · {s.title} · {s.version}
                </a>
              ))}
            </div>
            {button("verify")}
          </form>
        )}
        {course.decisions.map((d) => (
          <p key={String(d.decided)}>
            {t(d.action === "withdraw" ? "withdrawMove" : d.action)} · {d.reason} · {d.minutes} min
            · {d.actor}
          </p>
        ))}
        {!v.pilot.withdrawn_at && (
          <form method="post" class={grid}>
            {!!m.verification &&
              !closed &&
              v.repairs.map((r) => (
                <label class="sm:col-span-2" key={r.id}>
                  {r.description} · {r.repair}
                  <input class={input} name={"repair-" + r.id} maxLength={500} />
                </label>
              ))}
            {!!m.verification &&
              !closed &&
              checks.map((k) => (
                <label key={k}>
                  <input type="checkbox" name={k} /> {t(k === "partial" ? "partialCheck" : k)}
                </label>
              ))}
            <label>
              {t("reason")}
              <input name="reason" class={input} required maxLength={500} />
            </label>
            <label>
              {t("minutes")}
              <input name="minutes" type="number" min="0" class={input} required />
            </label>
            {!!m.verification && !closed && button("accept")}
            {course.current ? button("restore") : button("withdraw")}
          </form>
        )}
      </div>
    </details>
  );
}
