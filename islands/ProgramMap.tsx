import { useState, useEffect, useRef } from "preact/hooks";
import { I18nProvider, useI18n } from "../lib/i18n/context.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import Button from "../components/ui/Button.tsx";
import Select from "../components/ui/Select.tsx";
import Input from "../components/ui/Input.tsx";
import type { BankPreviewContext } from "./assessment_builder/BankQuestionPreview.tsx";
import { Setup, Settings, Rules, type Run } from "./ProgramSetup.tsx";
import { Detail } from "./ProgramDetail.tsx";
import { overall, observations, report, formName, measure, download } from "./ProgramReport.tsx";
import { breadcrumb, editionCsv, type Workspace, type Selection } from "../lib/program_map.ts";
type Props = BankPreviewContext & { query: string };
export default function ProgramMap(props: Props) {
  return (
    <I18nProvider payload={props.payload}>
      <Panel {...props} />
    </I18nProvider>
  );
}
function Panel(props: Props) {
  const i = useI18n(),
    t = (k: string) => i.t("items.program." + k);
  const query = new URLSearchParams(props.query);
  const [v, set] = useState<Workspace>(),
    [busy, wait] = useState(false),
    [status, tell] = useState(""),
    [id, choose] = useState(""),
    [exam, focus] = useState(query.get("exam") ?? ""),
    [search, filter] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const p = v?.plan,
    b = v?.packet,
    s = b?.selection;
  const run: Run = uiEvent(async (c, output) => {
    const win = output === "print" ? window.open("", "_blank") : undefined;
    if (win === null) return;
    wait(true);
    tell("");
    try {
      const response = await fetch("/api/items/programs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, selection: s, ...c }),
      });
      if (!response.ok) {
        const problem: { reason?: string } = await response.json();
        tell(problem.reason ?? "invalid");
        if (response.status === 403) set(undefined);
        win?.close();
        return;
      }
      const data: Workspace = await response.json();
      if (output) {
        if (data.packet) report(data.packet, t, win);
        else win?.close();
        return;
      }
      set(data);
      choose(data.plan?.id ?? String(c.id ?? id));
      if ((c.action === "inspect" && c.id !== undefined) || c.action === "packet") filter("");
      if (c.action === "import" && data.plan) {
        run({ action: "inspect", id: data.plan.id, selection: {} });
        return;
      }
      tell(
        c.action === "list"
          ? ""
          : data.issues?.length
            ? "invalid"
            : c.action === "inspect" || c.action === "packet"
              ? "loaded"
              : "saved",
      );
      if (c.focus) requestAnimationFrame(() => heading.current?.focus());
    } catch {
      win?.close();
      tell("offline");
    } finally {
      wait(false);
    }
  });
  const start = useRef(run);
  useEffect(() => start.current({ action: "list" }), []);
  const update = (patch: Partial<Selection>, move = false) =>
    run({ action: "inspect", selection: { ...s, ...patch }, focus: move });
  const current = b?.forms.find((f) => f.exam === exam) ?? b?.forms[0];
  const o = b?.objectives.find((x) => x.id === s?.objective);
  const open = { action: "packet", id, packet: b?.id };
  const archived = b && !p;
  return (
    <main class="mx-auto max-w-7xl space-y-4 px-5 py-6">
      <h1 class="text-3xl font-semibold">{t("title")}</h1>
      <div role="status" aria-live="polite">
        {busy ? t("loading") : status && t(status)}
      </div>
      {v?.issues?.map((msg, n) => (
        <p role="alert" key={n}>
          {msg
            .split(" · ")
            .map((k) =>
              ["quotes", "header", "fields", "duplicate", "cycle", "parent", "offline"].includes(k)
                ? t("fix" + k)
                : k === "exists"
                  ? t("exists")
                  : k,
            )
            .join(" · ")}
        </p>
      ))}
      {v && (
        <fieldset disabled={busy} class="min-w-0 space-y-5">
          <div class="flex flex-wrap items-end gap-3">
            <label class="grow">
              {t("name")}
              <Select
                value={id}
                onChange={(e) =>
                  run({
                    action: e.currentTarget.value ? "inspect" : "list",
                    id: e.currentTarget.value,
                    selection: {},
                  })
                }
              >
                <option value="">—</option>
                {v.programs.map((a) => (
                  <option key={a.id} value={a.id}>
                    {[a.name, a.period, a.provider, a.version].join(" · ")}
                  </option>
                ))}
              </Select>
            </label>
            {id && (
              <Button onClick={() => run({ action: "inspect", id, selection: archived ? {} : s })}>
                {t("refresh")}
              </Button>
            )}
          </div>
          {v.lead && !id && <Setup v={v} t={t} run={run} />}
          {p && v.lead && (
            <>
              <Settings key={id} v={v} p={p} t={t} run={run} exam={exam} />
              <Button size="sm" onClick={() => download(editionCsv(p.objectives), "edition.csv")}>
                {t("file")}
              </Button>
            </>
          )}
          {!!v.archives.length && (
            <details open={!p}>
              <summary class="cursor-pointer font-semibold">{t("committee")}</summary>
              {v.archives.map((a) => (
                <Button key={a.id} onClick={() => run({ ...open, packet: a.id })}>
                  {t(a.mode)} · {a.at}
                </Button>
              ))}
            </details>
          )}
          {b && s && o && (
            <>
              <h2 class="text-xl font-semibold">
                {[b.name, b.period, b.version, t(s.mode)].join(" · ")}
              </h2>
              <p class="text-sm">
                {b.at} · {b.id}
              </p>
              {p && v.lead && (
                <div class="flex flex-wrap items-end gap-3">
                  <label>
                    {t("mode")}
                    <Select
                      value={s.mode}
                      onChange={(e) => update({ mode: e.currentTarget.value as Selection["mode"] })}
                    >
                      {["draft", "signed", "published", "scored"].map((k) => (
                        <option key={k} value={k}>
                          {t(k)}
                        </option>
                      ))}
                    </Select>
                  </label>
                  {p.courses
                    .filter((a) => !a.alternative)
                    .map((a) => {
                      const choices = p.courses.filter((c) => c.family === a.family);
                      return (
                        choices.length > 1 && (
                          <label key={a.exam}>
                            {t("compare")} · {a.family}
                            <Select
                              value={
                                choices.find((c) => s.alternates.includes(c.exam))?.exam ?? a.exam
                              }
                              onChange={(e) => {
                                const next = e.currentTarget.value;
                                update({
                                  alternates: [
                                    ...s.alternates.filter(
                                      (x) => !choices.some((c) => c.exam === x),
                                    ),
                                    ...(next === a.exam ? [] : [next]),
                                  ],
                                });
                              }}
                            >
                              {choices.map((c) => (
                                <option key={c.exam} value={c.exam}>
                                  {v.assessments.find((x) => x.id === c.exam)?.title} · {c.course}
                                </option>
                              ))}
                            </Select>
                          </label>
                        )
                      );
                    })}
                  {s.mode === "scored" ? (
                    <>
                      <label>
                        {t("objective")}
                        <Select
                          value={o.id}
                          onChange={(e) => update({ objective: e.currentTarget.value })}
                        >
                          {p.objectives.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.code} · {x.title}
                            </option>
                          ))}
                        </Select>
                      </label>
                      <label>
                        {t("policy")}
                        <Select
                          value={s.policy}
                          onChange={(e) =>
                            update({
                              policy: e.currentTarget.value === "first" ? "first" : "latest",
                            })
                          }
                        >
                          {["first", "latest"].map((k) => (
                            <option key={k} value={k}>
                              {t(k)}
                            </option>
                          ))}
                        </Select>
                      </label>
                      {(["from", "to"] as const).map((k) => (
                        <label key={k}>
                          {t(k)}
                          <Input
                            type="date"
                            value={s[k]}
                            onChange={(e) => update({ [k]: e.currentTarget.value })}
                          />
                        </label>
                      ))}
                      {b.forms.map((f) => (
                        <label key={f.exam}>
                          {formName(f)}
                          <Select
                            value={s.assignments[f.exam] ?? ""}
                            onChange={(e) =>
                              update({
                                assignments: { ...s.assignments, [f.exam]: e.currentTarget.value },
                              })
                            }
                          >
                            <option value="">—</option>
                            {v.sources
                              .filter((a) => a.exam === f.exam)
                              .map((x) => (
                                <option key={x.id} value={x.id}>
                                  {x.title}
                                </option>
                              ))}
                          </Select>
                        </label>
                      ))}
                    </>
                  ) : null}
                  <Button
                    disabled={
                      !b.forms.length ||
                      (s.mode === "scored" && !b.forms.every((f) => f.verified && f.evidence))
                    }
                    onClick={() => run({ action: "archive" })}
                  >
                    {t(s.mode === "scored" ? "archivePrivate" : "archive")}
                  </Button>
                </div>
              )}
              {archived &&
                s.mode === "scored" &&
                b.forms.map((f) => <p key={f.exam}>{observations(b, f, t)}</p>)}
              {archived && (
                <div class="flex gap-3">
                  <Button onClick={() => run(open, "print")}>{t("print")}</Button>
                  <Button onClick={() => run(open, "csv")}>CSV</Button>
                </div>
              )}
              <p>{t("rules")}</p>
              {s.mode !== "scored" && (
                <label>
                  {t("search")}
                  <Input value={search} onInput={(e) => filter(e.currentTarget.value)} />
                </label>
              )}
              <div class="overflow-auto">
                <table class="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th scope="col" class="p-3">
                        {t("objective")}
                      </th>
                      {b.forms.map((f) => (
                        <th class="min-w-48 p-3" scope="col" key={f.exam}>
                          {formName(f)}
                        </th>
                      ))}
                      {!v.limited && (
                        <th scope="col" class="min-w-48 p-3">
                          {t("total")}
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {b.objectives
                      .filter((x) =>
                        s.mode === "scored"
                          ? o === x
                          : breadcrumb(b.objectives, x)
                              .toLowerCase()
                              .includes(search.toLowerCase()),
                      )
                      .sort((a, c) =>
                        breadcrumb(b.objectives, a).localeCompare(breadcrumb(b.objectives, c)),
                      )
                      .map((x) => (
                        <tr key={x.id} class={o === x ? "bg-base-200" : "border-t border-base-300"}>
                          <th scope="row" class="p-3">
                            {x.retired && t("retired")}{" "}
                            {p ? (
                              <button
                                type="button"
                                class="text-left underline"
                                onClick={() => update({ objective: x.id }, true)}
                              >
                                {breadcrumb(b.objectives, x)}
                              </button>
                            ) : (
                              breadcrumb(b.objectives, x)
                            )}
                          </th>
                          {b.forms.map((f) => (
                            <td class="p-3" key={f.exam}>
                              {p ? (
                                <button
                                  type="button"
                                  class="text-left underline"
                                  onClick={() => {
                                    focus(f.exam);
                                    update({ objective: x.id }, true);
                                  }}
                                >
                                  {measure(b, x, [f], t)}
                                </button>
                              ) : (
                                measure(b, x, [f], t)
                              )}
                            </td>
                          ))}
                          {!v.limited && (
                            <td class="p-3">
                              {measure(b, x, b.forms, t, true)}
                              {archived && (
                                <p>
                                  {[
                                    b.requirements[x.id]?.reference,
                                    b.requirements[x.id]?.owner,
                                    b.requirements[x.id]?.action,
                                    b.requirements[x.id]?.due,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                  </tbody>
                  {!v.limited && s.mode !== "scored" && (
                    <tfoot class="border-t border-base-300 font-semibold">
                      <tr>
                        <th scope="row" class="p-3">
                          {t("totalForm")}
                        </th>
                        {b.forms.map((f) => (
                          <td key={f.exam} class="p-3">
                            {overall(b, [f], t)}
                          </td>
                        ))}
                        <td class="p-3">{overall(b, b.forms, t)}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              {p && (
                <>
                  <h2 ref={heading} tabIndex={-1} class="text-xl font-semibold">
                    {o.code} · {o.title}
                  </h2>
                  <p>{[o.id, o.description, o.uri].filter(Boolean).join(" · ")}</p>
                  {v.lead && !o.retired && <Rules p={p} v={v} run={run} t={t} o={o} />}
                  {current && (
                    <Detail
                      key={[id, current.exam, o.id, s.mode].join(":")}
                      p={p}
                      f={current}
                      o={o}
                      snapshot={b}
                      run={run}
                      t={t}
                      preview={props}
                      members={v.members}
                    />
                  )}
                </>
              )}
            </>
          )}
        </fieldset>
      )}
    </main>
  );
}
