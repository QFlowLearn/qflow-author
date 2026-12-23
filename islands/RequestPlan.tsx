import { projectedForms } from "../lib/program_map.ts";
import { measure } from "./ProgramReport.tsx";
import type { Alignment } from "../lib/question_requests.ts";
import { useState } from "preact/hooks";
import { useI18n } from "../lib/i18n/context.tsx";

import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import Checkbox from "../components/ui/Checkbox.tsx";
import Textarea from "../components/ui/Textarea.tsx";
import type {
  Workspace,
  Command,
  Allocation,
  Brief,
  Detail,
  Target,
} from "../lib/question_requests.ts";
export function useLabels() {
  const i = useI18n();
  return (key: string) => i.t("items.request." + key);
}
const blank = (): Allocation => ({ writer: "", reviewer: "", instructions: "", count: 1, due: "" });
export type Run = (command: Command, output?: "print" | "csv") => void;
function Person({
  label,
  id,
  members,
  onChange,
}: {
  label: string;
  id: string;
  members: Record<string, string>;
  onChange: (id: string) => void;
}) {
  return (
    <label>
      {label}
      <Select aria-label={label} value={id} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="">—</option>
        {Object.entries(members).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </Select>
    </label>
  );
}
export function Fields({
  line,
  members,
  update,
}: {
  line: Brief;
  members: Record<string, string>;
  update: (b: Brief) => void;
}) {
  const t = useLabels();
  return (
    <>
      <Person
        label={t("writer")}
        id={line.writer}
        members={members}
        onChange={(writer) => update({ ...line, writer })}
      />
      <Person
        label={t("reviewer")}
        id={line.reviewer}
        members={members}
        onChange={(reviewer) => update({ ...line, reviewer })}
      />
      <label>
        {t("due")}
        <Input
          type="date"
          value={line.due}
          onInput={(e) => update({ ...line, due: e.currentTarget.value })}
        />
      </label>
      <label class="col-span-full">
        {t("instructions")}
        <Textarea
          value={line.instructions}
          onInput={(e) => update({ ...line, instructions: e.currentTarget.value })}
        />
      </label>
    </>
  );
}
export function targetName(t: Target, i: ReturnType<typeof useI18n>) {
  return [
    t.outcomeTitle,
    i.t("items.detail.questionType", { type: t.questionType }),
    i.t("inspector.cognitive." + t.cognitiveDemand),
    i.t("inspector.difficulty." + t.difficulty),
    t.actual + "/" + t.count,
  ].join(" · ");
}
export function PlanEditor({
  form,
  members,
  initial,
  stagePlacement,
  brief,
  short,
  run,
}: {
  form: NonNullable<Workspace["form"]>;
  members: Workspace["members"];
  initial: string;
  stagePlacement?: string;
  brief: string;
  short: number;
  run: Run;
}) {
  const t = useLabels();
  const i = useI18n();
  const [key, choose] = useState(initial);
  const target = form.targets.find((v) => v.id === key) ?? form.targets[0];
  const [lines, set] = useState<Allocation[]>([
    { ...blank(), instructions: brief, count: short || target?.remaining || 1 },
  ]);
  const [points, score] = useState(""),
    [rationale, requireReason] = useState(true),
    [reuse, allow] = useState(false);
  if (!target) return <p>{t("fixed")}</p>;
  const total = lines.reduce((n, l) => n + l.count, 0);
  return (
    <section class="space-y-4">
      <h2 class="text-xl font-semibold">{t("new")}</h2>
      <label>
        {t("target")}
        <Select value={target.id} onChange={(e) => choose(e.currentTarget.value)}>
          {form.targets.map((v) => (
            <option key={v.id} value={v.id}>
              {targetName(v, i)}
            </option>
          ))}
        </Select>
      </label>
      <div class="flex flex-wrap items-center gap-5">
        <label>
          {t("pointLabel")}
          <Input
            type="number"
            min="0"
            step="any"
            value={points}
            onInput={(e) => score(e.currentTarget.value)}
          />
        </label>
        <label>
          <Checkbox checked={rationale} onChange={(e) => requireReason(e.currentTarget.checked)} />{" "}
          {t("require")}
        </label>
        <label>
          <Checkbox checked={reuse} onChange={(e) => allow(e.currentTarget.checked)} /> {t("reuse")}
        </label>
      </div>
      {lines.map((l, n) => {
        function update(line: Allocation) {
          set(lines.map((x, index) => (index === n ? line : x)));
        }
        return (
          <div key={n} class="grid gap-3 border-t border-base-300 py-3 sm:grid-cols-4">
            <Fields line={l} members={members} update={(b) => update({ ...l, ...b })} />
            <label>
              {t("quantity")}
              <Input
                type="number"
                min="1"
                max="200"
                value={l.count}
                onInput={(e) => update({ ...l, count: Number(e.currentTarget.value) })}
              />
            </label>
            {lines.length > 1 && (
              <Button variant="text" onClick={() => set(lines.filter((_, index) => index !== n))}>
                {t("remove")}
              </Button>
            )}
          </div>
        );
      })}
      <Button
        onClick={() =>
          set([...lines, { ...blank(), reviewer: lines[0].reviewer, due: lines[0].due }])
        }
      >
        {t("add")}
      </Button>
      <p role="status" class="font-semibold">
        {target.remaining} {t("needed")} · {total} {t("requested")} ·{" "}
        {Math.max(0, total - target.remaining)} {t("extras")}
      </p>
      <p>{t("rights")}</p>
      <Button
        variant="primary"
        disabled={
          total > 200 ||
          lines.some(
            (l) =>
              !l.writer ||
              !l.reviewer ||
              !l.due ||
              !l.instructions.trim() ||
              l.writer === l.reviewer ||
              !Number.isInteger(l.count) ||
              l.count < 1,
          ) ||
          (!!points && Number(points) <= 0)
        }
        onClick={() =>
          run({
            action: "plan",
            exam: form.id,
            target: target.id,
            stagePlacement,
            allocations: lines,
            settings: { points: points ? Number(points) : null, rationale, reuse },
          })
        }
      >
        {t("save")}
      </Button>
    </section>
  );
}
export function Placement({
  form,
  d,
  run,
  ids,
}: {
  form: NonNullable<Workspace["form"]>;
  d: Detail;
  run: Run;
  ids: string[];
}) {
  const t = useLabels();
  const [part, section] = useState(form.parts[0]?.id ?? ""),
    [replace, swap] = useState(d.context?.placement ?? "");
  const selected = d.slots.filter((s) => ids.includes(s.id) && s.stage === "ready");
  const old = form.replace.find((p) => p.id === replace && p.part === part);
  const i = useI18n(),
    label = (k: string) => i.t("items.program." + k);
  const [confirmed, mark] = useState<Alignment[]>([]),
    [reason, explain] = useState("");
  const submissions = selected.map((s) => s.attempts.at(-1)!);
  const alignments = confirmed
    .filter(
      (a) =>
        submissions.some((s) => s.revisionId === a.revision) &&
        form.programs?.some((p) => p.program === a.program),
    )
    .map((a) => ({ ...a, reason }));
  if (!selected.length || !d.current) return null;
  const n = selected.length - (old ? 1 : 0);
  const points =
    selected.some((s) => s.points == null) || old?.points === null
      ? null
      : selected.reduce((a, s) => a + (s.points ?? 0), 0) - (old?.points ?? 0);
  const remaining = d.current.remaining - n;
  return (
    <section class="space-y-3 border-y border-base-300 py-4">
      <h3 class="text-lg font-semibold">{t("preview")}</h3>
      <label>
        {t("section")}
        <Select
          value={part}
          onChange={(e) => {
            section(e.currentTarget.value);
            swap("");
          }}
        >
          {form.parts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </Select>
      </label>
      <label>
        {t("replace")}
        <Select value={replace} onChange={(e) => swap(e.currentTarget.value)}>
          <option value="">{t("append")}</option>
          {form.replace
            .filter((p) => p.part === part)
            .map((p) => (
              <option value={p.id} key={p.id}>
                {p.title}
              </option>
            ))}
        </Select>
      </label>
      {selected.map((s) => (
        <p key={s.id}>
          {s.attempts.at(-1)?.title} · r{s.attempts.at(-1)?.revision}
        </p>
      ))}
      <p role="status">
        {form.count} → {form.count + n} · {d.current.outcomeTitle} {d.current.actual} →{" "}
        {d.current.actual + n} · {points === null ? "—" : (points >= 0 ? "+" : "") + points}{" "}
        {t("pts")}
      </p>
      {form.programs?.map((p) => {
        const projected = projectedForms(p, form.id, old?.id, submissions, alignments);
        return (
          <div key={p.program} class="space-y-3">
            <a class="font-semibold underline" href={"/items/programs?exam=" + form.id}>
              {p.name} · {p.version} · {p.period}
            </a>
            {submissions.map((sub) => (
              <details key={sub.revisionId}>
                <summary>
                  {label("confirm")} · {sub.title} r{sub.revision}
                </summary>
                {p.objectives
                  .filter((o) => !o.retired)
                  .map((o) => {
                    const match = (a: Alignment) =>
                      a.revision === sub.revisionId &&
                      a.program === p.program &&
                      a.objective === o.id;
                    return (
                      <label class="block" key={o.id}>
                        <input
                          type="checkbox"
                          checked={alignments.some(match)}
                          onChange={(e) =>
                            mark(
                              e.currentTarget.checked
                                ? [
                                    ...confirmed,
                                    {
                                      revision: sub.revisionId,
                                      program: p.program,
                                      objective: o.id,
                                      reason: "",
                                    },
                                  ]
                                : confirmed.filter((a) => !match(a)),
                            )
                          }
                        />{" "}
                        {o.code} · {o.title} · {o.description}
                      </label>
                    );
                  })}
              </details>
            ))}
            {p.objectives.map((o) => {
              const before = measure(p, o, p.forms, label, true),
                after = measure(p, o, projected, label, true);
              return (
                before !== after && (
                  <p key={o.id} role="status">
                    {o.code} · {before} → {after}
                  </p>
                )
              );
            })}
          </div>
        );
      })}
      {!!alignments.length && (
        <label>
          {label("reason")}
          <Input value={reason} onInput={(e) => explain(e.currentTarget.value)} />
        </label>
      )}
      {form.reviewed && <p>{t("signature")}</p>}
      {remaining < 0 || (old && selected.length !== 1) ? (
        <p>{t("capacity")}</p>
      ) : (
        <Button
          variant="primary"
          disabled={!!alignments.length && !reason.trim()}
          onClick={() =>
            run({
              action: "place",
              alignments,
              id: d.id,
              part,
              slots: selected.map((s) => s.id),
              replace: old?.id,
              confirmed: true,
            })
          }
        >
          {t("place")} {selected.length} · {remaining} {t("needed")}
        </Button>
      )}
    </section>
  );
}
