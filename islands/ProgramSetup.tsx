import { useState } from "preact/hooks";
import type { JSX } from "preact";
import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import Textarea from "../components/ui/Textarea.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import { csv, template, type Workspace, type Program, type Objective } from "../lib/program_map.ts";
import { download, type Translate } from "./ProgramReport.tsx";
export type Run = (c: Record<string, unknown>, output?: "print" | "csv") => void;
type Props = { v: Workspace; t: Translate; run: Run };
const grid = "grid gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end";
function submit(fn: (fields: Record<string, string>) => void) {
  return (e: JSX.TargetedSubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    fn(Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])));
  };
}
export function Setup({ v, t, run }: Props) {
  const [data, set] = useState(template.split("\n")[0]);
  const [pending, preview] = useState<Record<string, string>>();
  const [manual, toggle] = useState(false);
  const edit = (value: string) => {
    set(value);
    preview(undefined);
  };
  return (
    <details class="space-y-4 border-y border-base-300 py-4">
      <summary class="cursor-pointer font-semibold">{t("create")}</summary>
      <div class="flex flex-wrap gap-3">
        <Button onClick={() => download(template, "framework.csv")}>{t("template")}</Button>
        <Button onClick={() => toggle(!manual)}>{t("manual")}</Button>
        <Input
          type="file"
          accept=".csv"
          aria-label={t("file")}
          onChange={uiEvent(async (e: JSX.TargetedEvent<HTMLInputElement>) => {
            const file = e.currentTarget.files?.[0];
            if (file) edit(await file.text());
          })}
        />
      </div>
      {manual && (
        <form
          class={grid}
          onSubmit={submit((x) => {
            edit(
              data.trim() +
                "\n" +
                csv([[x.id, x.code, x.objective, x.description, x.parent, x.uri, x.status]], false),
            );
            toggle(false);
          })}
        >
          {["id", "code", "objective", "description", "parent", "uri"].map((k, n) => (
            <label key={k}>
              {t(k)}
              <Input name={k} required={n < 3} />
            </label>
          ))}
          <label>
            {t("state")}
            <Select name="status">
              {["active", "retired"].map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit">{t("add")}</Button>
        </form>
      )}
      <form
        class="space-y-3"
        onInput={() => preview(undefined)}
        onSubmit={submit((x) => {
          preview(x);
          run({ ...x, action: "preview" });
        })}
      >
        <div class={grid}>
          {["name", "period", "provider", "version"].map((k) => (
            <label key={k}>
              {t(k)}
              <Input name={k} required />
            </label>
          ))}
        </div>
        <label>
          {t("prior")}
          <Select name="prior">
            <option value="">—</option>
            {v.programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.period} · {p.version}
              </option>
            ))}
          </Select>
        </label>
        <label>
          CSV
          <Textarea
            rows={6}
            name="csv"
            class="font-mono"
            value={data}
            onInput={(e) => edit(e.currentTarget.value)}
          />
        </label>
        <Button type="submit">{t("preview")}</Button>
      </form>
      {pending && v.changes && (
        <div class="space-y-2">
          <p>{t("newEdition")}</p>
          <ul class="max-h-64 overflow-auto">
            {v.changes.map((c, n) => (
              <li key={n}>{c}</li>
            ))}
          </ul>
          {!v.issues?.length && (
            <Button
              variant="primary"
              onClick={() => run({ ...pending, confirmed: true, action: "import" })}
            >
              {t("import")}
            </Button>
          )}
        </div>
      )}
    </details>
  );
}
export function Settings({ p, v, t, run, exam }: { p: Program; exam: string } & Props) {
  const [selected, choose] = useState(
    v.assessments.find((a) => a.id === exam)?.id || p.courses[0]?.exam || v.assessments[0]?.id,
  );
  const c = p.courses.find((x) => x.exam === selected);
  const options = Object.entries(v.members).map(([id, name]) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));
  return (
    <details class="space-y-4 border-y border-base-300 py-3" open={!p.courses.length}>
      <summary class="cursor-pointer font-semibold">{t("settings")}</summary>
      <form
        class={grid}
        key={selected}
        onSubmit={submit((x) => run({ ...x, action: "course", alternative: !!x.alternative }))}
      >
        <label>
          {t("exam")}
          <Select name="exam" value={selected} onChange={(e) => choose(e.currentTarget.value)}>
            {v.assessments.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </Select>
        </label>
        <label>
          {t("course")}
          <Input name="course" defaultValue={c?.course} required />
        </label>
        <label>
          {t("family")}
          <Input name="family" defaultValue={c?.family} required />
        </label>
        <label>
          {t("instructor")}
          <Select name="instructor" value={c?.instructor ?? v.actor}>
            {options}
          </Select>
        </label>
        <label>
          <input name="alternative" type="checkbox" defaultChecked={c?.alternative} />{" "}
          {t("alternative")}
        </label>
        <Button type="submit">{t("saveCourse")}</Button>
        {c && (
          <Button
            type="button"
            variant="danger-ghost"
            onClick={() => {
              if (window.confirm(t("remove") + " · " + c.course + "?"))
                run({ action: "removeCourse", exam: c.exam });
            }}
          >
            {t("remove")}
          </Button>
        )}
      </form>
      <h3 class="font-semibold">{t("committee")}</h3>
      <form class={grid} onSubmit={submit((x) => run({ ...x, action: "reader", grant: true }))}>
        <label>
          {t("reader")}
          <Select name="reader">{options}</Select>
        </label>
        <Button type="submit">{t("grant")}</Button>
      </form>
      {p.readers.map((reader) => (
        <Button key={reader} onClick={() => run({ action: "reader", reader, grant: false })}>
          {t("revoke")} · {v.members[reader] ?? reader}
        </Button>
      ))}
    </details>
  );
}
export function Rules({ p, v, t, run, o }: { p: Program; o: Objective } & Props) {
  const r = p.requirements[o.id];
  return (
    <details class="space-y-3">
      <summary class="cursor-pointer font-semibold">
        {t("rule")} · {[r?.owner, r?.action, r?.due].filter(Boolean).join(" · ")}
      </summary>
      <form
        class={grid}
        key={o.id}
        onSubmit={submit((x) =>
          run({
            ...x,
            objective: o.id,
            action: "requirement",
            questions: x.questions ? Number(x.questions) : null,
            exams: x.exams ? Number(x.exams) : null,
            external: !!x.external,
          }),
        )}
      >
        {(["questions", "exams", "owner", "reference", "task", "due"] as const).map((k, n) => (
          <label key={k}>
            {t(k)}
            <Input
              type={n < 2 ? "number" : k === "due" ? "date" : "text"}
              min={n < 2 ? 0 : undefined}
              name={k}
              defaultValue={(k === "task" ? r?.action : r?.[k]) ?? ""}
            />
          </label>
        ))}
        <label>
          <input type="checkbox" name="external" defaultChecked={r?.external} /> {t("external")}
        </label>
        <Button type="submit">{t("save")}</Button>
      </form>
      {r && (
        <p>
          {v.members[r.by] ?? r.by} · {r.at}
        </p>
      )}
    </details>
  );
}
