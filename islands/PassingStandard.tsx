import { Editor, Preview } from "./FollowUp.tsx";
import { useRef, useState, useEffect } from "preact/hooks";
import { I18nProvider } from "../lib/i18n/context.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import Textarea from "../components/ui/Textarea.tsx";
import { FacultyQuestion } from "./assessment_builder/FacultyQuestion.tsx";
import type { BankPreviewContext } from "./assessment_builder/BankQuestionPreview.tsx";
import { conflicts } from "../lib/program_map.ts";
import {
  binary,
  eligible,
  scopes,
  maximum,
  boundary,
  attainable,
  sameJudgment,
  type Rule,
  type StandardView,
} from "../lib/passing_standard.ts";
import { RecordSheet, RoundTable, useLabels, Wording } from "./StandardRecord.tsx";

type Props = BankPreviewContext & { query: string };
export default function PassingStandard(props: Props) {
  return (
    <I18nProvider payload={props.payload}>
      <Workspace {...props} />
    </I18nProvider>
  );
}
const blank: Rule = { scope: "overall", unit: "percent", value: "" };
function Workspace(props: Props) {
  const { t, fmt, date } = useLabels();
  const exam = new URLSearchParams(props.query).get("exam");
  const [view, set] = useState<StandardView>(),
    [busy, wait] = useState(false),
    [status, tell] = useState("loading");
  const [privateNote, setPrivate] = useState("");
  const [rules, edit] = useState<Rule[]>([blank]),
    [reason, explain] = useState(""),
    [approver, assign] = useState(""),
    [panel, setPanelEvidence] = useState(false),
    [selected, select] = useState("");
  const [description, describe] = useState(""),
    [calibration, example] = useState(""),
    [judges, invite] = useState<string[]>([]),
    [minimum, requireCount] = useState("1");
  const [index, choose] = useState(0),
    [key, reveal] = useState(false),
    [note, comment] = useState(""),
    [value, rate] = useState(""),
    [conflict, recuse] = useState(false);
  const run = uiEvent(async (action: string, extra: object = {}) => {
    wait(true);
    tell("loading");
    try {
      const res = await fetch("/api/items/standard", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exam, action, signature: view?.signature, reason, ...extra }),
      });
      if (!res.ok) {
        tell(((await res.json()) as { reason?: string }).reason ?? "invalid");
        return;
      }
      const v: StandardView = await res.json();
      const b = v.book,
        prior = b.proposal ?? b.copy ?? b.history.find((e) => e.edition === b.active);
      if (action === "read" || action === "withdraw") {
        setPrivate(b.privateNote ?? "");
        edit(prior?.rules ?? [blank]);
        const r = b.rounds.at(-1) ?? b.history.at(-1)?.rounds.at(-1);
        if (r) {
          describe(r.description);
          example(r.calibration);
          invite(r.judges.filter((j) => v.faculty[j]));
          requireCount(String(r.minimum));
        }
      }
      if (action === "close") setPanelEvidence(true);
      if (action === "round" || action === "approve") setPanelEvidence(false);
      if (action !== "rate") explain("");
      if (action === "read" || action === "rate" || action === "round")
        openQuestion(v, action === "rate" ? Math.min(index + 1, v.form.slots.length - 1) : 0);
      if (action === "approve" || action === "read")
        select(b.active ?? b.history.at(-1)?.edition ?? "");
      set(v);
      tell(action === "read" ? "" : "saved");
    } catch {
      tell("invalid");
    } finally {
      wait(false);
    }
  });
  const start = useRef(() => run("read"));
  useEffect(() => {
    start.current();
  }, []);
  const round = view?.book.rounds.at(-1);
  const slot = view?.form.slots[index];
  function openQuestion(data: StandardView, position: number) {
    choose(position);
    const rating = data.book.rounds.at(-1)?.ratings[data.user]?.[data.form.slots[position].id];
    rate(String(rating?.value ?? ""));
    comment(rating?.note ?? "");
    recuse(!!rating?.conflict);
    reveal(false);
  }
  const alert = (
    <p class="font-medium" role="status">
      {status && t(status)}
    </p>
  );
  if (!view || !slot) return alert;
  const { user, faculty, form, book } = view;
  const options = scopes(form),
    all = options[0],
    active = book.history.find((e) => e.edition === book.active),
    sheet = book.history.find((e) => e.edition === selected),
    p = book.proposal;
  const prior = p ?? book.copy ?? active ?? round;
  const current = active?.signature === view.signature && !!faculty[active.approver];
  const open = round && !round.closed && round.signature === view.signature;
  const chair = view.director || !(p || round) || (p?.author ?? round?.chair) === user;
  const valid = eligible(form);
  const canJudge = open && round.judges.includes(user);
  const bad = form.slots.flatMap((s, n) => (binary(s) ? [] : [n + 1]));
  const update = (n: number, patch: Partial<Rule>) =>
    edit(rules.map((r, j) => (n === j ? { ...r, ...patch } : r)));
  const label = (scope: string) =>
    scope === "overall"
      ? t("overall")
      : (options.find((o) => o.scope === scope)?.label ?? t("stale"));
  return (
    <main class="mx-auto max-w-5xl space-y-6 p-4 [overflow-wrap:anywhere] sm:p-8">
      <header class="space-y-2">
        <Button href={"/assessments/" + exam}>{t("back")}</Button>
        <h1 class="text-2xl font-semibold">
          {form.title} · {t("title")}
        </h1>
        <p>
          {t("maximum")} {fmt(maximum(form, all))} ·{" "}
          {current
            ? t("approved")
            : p
              ? t("proposed")
              : active || round || book.copy
                ? t("draft")
                : t("none")}
        </p>
        {(!valid ||
          (active && !current) ||
          (p && p.signature !== view.signature) ||
          (round && round.signature !== view.signature)) && (
          <p role="alert">{t(valid ? "stale" : "fixed")}</p>
        )}
        {alert}
      </header>
      {prior && (
        <details>
          <summary>
            {t("changes")} · {fmt(maximum(prior.form, scopes(prior.form)[0]))} →{" "}
            {fmt(maximum(form, all))}
          </summary>
          {Array.from({ length: Math.max(prior.form.slots.length, form.slots.length) }, (_, n) => {
            const a = prior.form.slots[n],
              b = form.slots[n];
            return a &&
              b &&
              (book.copy
                ? a.revisionId === b.revisionId
                : a.id === b.id && sameJudgment(prior.form, form, b)) ? null : (
              <p key={n}>
                {n + 1}. {a?.title} r{a?.revision} ({a?.points}) → {b?.title} r{b?.revision} (
                {b?.points})
              </p>
            );
          })}
        </details>
      )}
      {p && (
        <section class="space-y-3 border-y py-5">
          <h2 class="font-semibold">
            {t("proposed")} · {faculty[p.author]} · {date(p.at)} → {faculty[p.approver]}
          </h2>
          <Wording proposal={p} />
          {p.approver === user && (
            <Button
              variant="primary"
              disabled={busy || p.signature !== view.signature}
              onClick={() => run("approve", { proposedAt: p.at })}
            >
              {t("approve")}
            </Button>
          )}
        </section>
      )}
      <fieldset disabled={busy} class="min-w-0 space-y-6">
        <details class="space-y-4 border-b pb-4" open={!!round}>
          <summary class="cursor-pointer text-lg font-semibold">{t("panel")}</summary>
          {bad.length > 0 && (
            <p>
              {t("binary")} · {bad.join(", ")}
            </p>
          )}
          {book.rounds.map(
            (r, n) =>
              r.closed && (
                <details key={n} open={round === r}>
                  <summary>
                    {t("panel")} {n + 1} · {date(r.closed)}
                  </summary>
                  <RoundTable round={r} />
                </details>
              ),
          )}
          {open && (
            <section class="space-y-3">
              <p>{round.description}</p>
              <p>
                {t("calibration")} · {round.calibration}
              </p>
              {round.judges.map((j) => (
                <p key={j}>
                  {faculty[j] ?? "—"} ·{" "}
                  {
                    Object.values(round.ratings[j] ?? {}).filter(
                      (v) => v.submitted || v.value !== null,
                    ).length
                  }
                  /{form.slots.length}
                  {round.chair === user &&
                    form.slots.map((s, n) => {
                      const r = round.ratings[j]?.[s.id];
                      return r?.conflict ? (
                        <span key={s.id}>
                          {" "}
                          · {t("conflict")} #{n + 1}
                        </span>
                      ) : null;
                    })}
                </p>
              ))}
              {canJudge && (
                <>
                  <label>
                    {t("question")}
                    <Select
                      value={index}
                      onChange={(e) => openQuestion(view, +e.currentTarget.value)}
                    >
                      {form.slots.map((s, n) => (
                        <option key={s.id} value={n}>
                          {n + 1}. {s.title} {round.ratings[user]?.[s.id]?.value != null ? "✓" : ""}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <FacultyQuestion bank={props} form={form} slot={slot} reveal={key} />
                  <label class="block">
                    <input type="checkbox" checked={key} onChange={() => reveal(!key)} /> {t("key")}
                  </label>
                  <label>
                    {t("probability")}
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      disabled={conflict}
                      value={value}
                      onInput={(e) => rate(e.currentTarget.value)}
                    />
                  </label>
                  <label class="block">
                    <input type="checkbox" checked={conflict} onChange={() => recuse(!conflict)} />{" "}
                    {t("conflict")}
                  </label>
                  <label>
                    {t("note")}
                    <Input value={note} onInput={(e) => comment(e.currentTarget.value)} />
                  </label>
                  <Button
                    onClick={() =>
                      run("rate", {
                        slot: slot.id,
                        value: value === "" ? null : +value,
                        note,
                        conflict,
                      })
                    }
                  >
                    {t("rate")}
                  </Button>
                </>
              )}
              {round.chair === user && (
                <>
                  <label class="block">
                    {t("discussion")}
                    <Textarea value={reason} onInput={(e) => explain(e.currentTarget.value)} />
                  </label>
                  <Button onClick={() => run("close")}>{t("close")}</Button>
                </>
              )}
            </section>
          )}
          {chair && (!open || round.judges.some((j) => !faculty[j])) && !bad.length && (
            <>
              <label class="block">
                {t("description")}
                <Textarea value={description} onInput={(e) => describe(e.currentTarget.value)} />
              </label>
              <label class="block">
                {t("calibration")}
                <Textarea value={calibration} onInput={(e) => example(e.currentTarget.value)} />
              </label>
              <fieldset>
                <legend>{t("judge")}</legend>
                {Object.entries(faculty).map(([id, name]) => (
                  <label key={id} class="block">
                    <input
                      type="checkbox"
                      checked={judges.includes(id)}
                      onChange={(e) =>
                        invite(
                          e.currentTarget.checked
                            ? [...judges, id]
                            : judges.filter((j) => j !== id),
                        )
                      }
                    />{" "}
                    {name}
                  </label>
                ))}
              </fieldset>
              <label>
                {t("quorum")}
                <Input
                  type="number"
                  min="1"
                  value={minimum}
                  onInput={(e) => requireCount(e.currentTarget.value)}
                />
              </label>
              <Button onClick={() => run("round", { description, calibration, judges, minimum })}>
                {t("round")}
              </Button>
            </>
          )}
        </details>
        {chair && (
          <>
            <p>{t("scope")}</p>
            {rules.map((r, n) => {
              const option = options.find((o) => o.scope === r.scope);
              const max = option ? maximum(form, option) : 0,
                b = boundary(r, max),
                first = option ? attainable(form, option, b) : null;
              return (
                <section class="space-y-3" key={r.scope}>
                  <h3 class="font-semibold">
                    {label(r.scope)} · {t("maximum")} {fmt(max)}
                  </h3>
                  <div class="grid gap-3 sm:grid-cols-2">
                    <Select
                      aria-label={label(r.scope)}
                      value={r.unit}
                      onChange={(e) => update(n, { unit: e.currentTarget.value as Rule["unit"] })}
                    >
                      {["percent", "points"].map((x) => (
                        <option key={x} value={x}>
                          {t(x)}
                        </option>
                      ))}
                    </Select>
                    <Input
                      aria-label={t("minimum") + " · " + label(r.scope)}
                      inputMode="decimal"
                      placeholder={t("minimum")}
                      value={r.value}
                      onInput={(e) => update(n, { value: e.currentTarget.value })}
                    />
                  </div>
                  {r.value &&
                    Number.isFinite(b) &&
                    (b <= 0 || b > max ? (
                      <p role="alert">{t("rule")}</p>
                    ) : (
                      <p>
                        {fmt(b)} / {fmt(max)} · {t("below")} {fmt(Math.max(0, b - 0.01))} ·{" "}
                        {t("meets")} {fmt(b)} {b + 0.01 <= max && " / " + fmt(b + 0.01)}
                        {first !== null && (
                          <strong class="block">
                            {t("attainable")} · {fmt(first)}
                          </strong>
                        )}
                      </p>
                    ))}
                  <p>
                    {t("question")} {option?.members.map((x) => x + 1).join(", ")}
                  </p>
                  <Editor
                    rules={rules}
                    index={n}

                    checks={view.checks ?? []}
                    change={(followUp) => update(n, { followUp })}
                  />
                  {n > 0 && (
                    <Button onClick={() => edit(rules.filter((x) => x !== r))}>
                      − {label(r.scope)}
                    </Button>
                  )}
                </section>
              );
            })}
            <Preview rules={rules} form={form} />
            {rules.some((r) => r.followUp) &&
              (view.director || user === (p?.author ?? book.history.at(-1)?.author)) && (
                <div>
                  <label>
                    {t("tasknote")}
                    <textarea
                      class="ds-textarea block w-full"
                      value={privateNote}
                      onInput={(e) => setPrivate(e.currentTarget.value)}
                    />
                  </label>
                  <Button onClick={() => run("privateNote", { note: privateNote })}>
                    {t("tasksave")}
                  </Button>
                </div>
              )}
            <label class="block">
              {t("required")}
              <Select
                value=""
                onChange={(e) => {
                  if (e.currentTarget.value)
                    edit([...rules, { ...blank, scope: e.currentTarget.value }]);
                  e.currentTarget.value = "";
                }}
              >
                <option value="">+</option>
                {options
                  .filter((o) => !rules.some((r) => r.scope === o.scope))
                  .map((o) => (
                    <option key={o.scope} value={o.scope}>
                      {o.label} · {maximum(form, o)}
                    </option>
                  ))}
              </Select>
            </label>
            <details>
              <summary>
                {t("question")} · {form.slots.length}
              </summary>
              {form.slots.map((s, n) => {
                const maps = form.programMaps ?? [];
                return (
                  <div key={s.id} class="border-b py-3">
                    <p class="font-medium">
                      {n + 1}. {s.title} · {s.points} {t("points")}
                    </p>
                    <p>
                      {options
                        .filter((o) => o.members.includes(n) && o !== all)
                        .map((o) => o.label)
                        .join(" · ")}{" "}
                      {maps.length &&
                      !options.some((o) => o.scope.includes("/") && o.members.includes(n))
                        ? t("anonymous")
                        : ""}
                    </p>
                    {maps.some((m) => conflicts(m).has(s.revisionId)) && <p>{t("ambiguous")}</p>}
                    {maps.some((m) => m.slots.some((x) => x.placement === s.id && x.pilot)) && (
                      <p>{t("pilot")}</p>
                    )}
                    {rules.map((r) => {
                      const o = options.find((o) => o.scope === r.scope);
                      if (!o?.members.includes(n)) return null;
                      const max = maximum(form, o),
                        after = max - (s.points ?? 0),
                        b = boundary(r, after);
                      return (
                        <p key={r.scope}>
                          {label(r.scope)} · {t("exclude")}{" "}
                          {after <= 0 || b > after ? t("pending") : fmt(b) + " / " + fmt(after)} ·{" "}
                          {t("restore")} {fmt(boundary(r, max))} / {fmt(max)}
                        </p>
                      );
                    })}
                  </div>
                );
              })}
            </details>
            {round?.closed && (
              <label>
                <input type="checkbox" checked={panel} onChange={() => setPanelEvidence(!panel)} />{" "}
                {t("use")}
              </label>
            )}
            <label class="block">
              {t("approver")}
              <Select value={approver} onChange={(e) => assign(e.currentTarget.value)}>
                <option value="">—</option>
                {Object.entries(faculty)
                  .filter(([id]) => id !== user)
                  .map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </Select>
            </label>
            <label class="block">
              {panel && round?.closed ? t("adopt") : t("reasonLabel")}
              <Textarea value={reason} onInput={(e) => explain(e.currentTarget.value)} />
            </label>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={!valid}
                onClick={() =>
                  run("propose", {
                    approver,
                    panel: !!round?.closed && panel,
                    rules: rules.map((r) => ({ ...r, value: r.value.trim().replace(",", ".") })),
                  })
                }
              >
                {t("propose")}
              </Button>
              {(view.director ||
                (!book.history.length && (p?.author === user || round?.chair === user))) &&
                (p || active || round || book.copy) && (
                  <Button onClick={() => run("withdraw")}>{t("withdraw")}</Button>
                )}
            </div>
          </>
        )}
      </fieldset>
      {sheet && (
        <section class="space-y-4">
          <label>
            {t("history")}
            <Select value={selected} onChange={(e) => select(e.currentTarget.value)}>
              {book.history.map((e, n) => (
                <option key={e.edition} value={e.edition}>
                  {n + 1} · {date(e.approved)} ·{" "}
                  {t(e === active && current ? "approved" : "superseded")}
                </option>
              ))}
            </Select>
          </label>
          <RecordSheet
            edition={sheet}
            appendix={view.director || sheet.author === user || sheet.approver === user}
          />
        </section>
      )}
    </main>
  );
}
