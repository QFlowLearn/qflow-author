import { useState, useEffect, useRef } from "preact/hooks";
import { I18nProvider, useI18n } from "../lib/i18n/context.tsx";
import { uiEvent } from "../lib/client/ui_event.ts";
import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";
import Select from "../components/ui/Select.tsx";
import Checkbox from "../components/ui/Checkbox.tsx";
import Textarea from "../components/ui/Textarea.tsx";
import BankQuestionPreview, {
  type BankPreviewContext,
} from "./assessment_builder/BankQuestionPreview.tsx";
import {
  type Workspace,
  type Command,
  type Target,
  type FollowUp,
  type Source,
  disposition,
} from "../lib/post_exam.ts";
import {
  findings,
  History,
  HistoryTable,
  labels,
  printFollowUp,
  status,
} from "./PostExamHistory.tsx";

type Props = BankPreviewContext & { query: string };
export default function PostExam(props: Props) {
  return (
    <I18nProvider payload={props.payload}>
      <FollowUpPanel {...props} />
    </I18nProvider>
  );
}

function FollowUpPanel(props: Props) {
  const i = useI18n(),
    t = labels(i);
  const params = new URLSearchParams(props.query),
    item = params.get("item"),
    exam = params.get("exam"),
    revision = Number(params.get("revision"));
  const [view, set] = useState<Workspace>();
  const [busy, wait] = useState(false),
    [message, tell] = useState("");
  const [source, choose] = useState<Source>();
  const [selected, select] = useState<string[]>([]);
  const [active, open] = useState("");
  const [due, date] = useState(""),
    [owner, assign] = useState("");
  const [note, write] = useState("");
  const [filter, filterBy] = useState({
    due: "",
    source: "",
    state: "",
    owner: "",
    outcome: "",
    decision: "",
  });
  const heading = useRef<HTMLHeadingElement>(null);
  function focus() {
    requestAnimationFrame(() => heading.current?.focus());
  }
  async function send(cmd: Command, win?: Window) {
    wait(true);
    tell("");
    try {
      const response = await fetch("/api/items/follow-up" + props.query, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(cmd),
      });
      if (!response.ok) {
        tell(response.status === 503 ? "unavailable" : "error");
        win?.close();
        return;
      }
      const data: Workspace = await response.json();
      if (win) {
        if (data.offline) {
          win.close();
          tell("unavailable");
        } else printFollowUp(win, data, i);
        return;
      }
      set(data);
      if (cmd.action === "preview" && !data.preview) tell("reopened");
      else if (cmd.action !== "preview" && cmd.action !== "inspect") {
        tell("saved");
        select([]);
        write("");
        if ("ids" in cmd && cmd.action !== "assign" && cmd.action !== "exception") {
          const next = findings(data).find(
            (x) => matches(x) && status(x.task) === "open" && !cmd.ids.includes(x.task.id),
          );
          open(next?.task.id ?? "");
          focus();
        }
      }
    } catch {
      tell("error");
      win?.close();
    } finally {
      wait(false);
    }
  }
  const run = uiEvent(send);
  const start = useRef(uiEvent(() => send({ action: "inspect" })));
  useEffect(() => start.current(), []);
  const entries = view ? findings(view) : [];
  type Row = (typeof entries)[number];
  function matches(r: Row) {
    return (
      (!filter.source || r.book.source.assignment === filter.source) &&
      (!filter.due || r.owner?.due === filter.due) &&
      (!filter.owner || r.owner?.owner === filter.owner) &&
      (!filter.state || status(r.task) === filter.state) &&
      (!filter.outcome || r.outcome === filter.outcome) &&
      (!filter.decision || r.task.decision === filter.decision)
    );
  }
  const rows = entries.filter(matches);
  const row = rows.find((r) => r.task.id === active);
  function show(id: string) {
    open(id);
    write("");
    focus();
  }
  function menu(key: keyof typeof filter, options: [string, string][]) {
    return (
      <label>
        {t(key)}
        <Select
          size="sm"
          aria-label={t(key)}
          value={filter[key]}
          onChange={(e) => {
            filterBy({ ...filter, [key]: e.currentTarget.value });
            select([]);
            open("");
            write("");
          }}
        >
          <option value="">{t("all")}</option>
          {options.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  function history() {
    if (!view) return null;
    const books = view.books.slice().sort((a, b) => b.source.date.localeCompare(a.source.date));
    const exact = books.some((b) =>
      b.history.some((e) => e.items.some((r) => r.uses.some((u) => u.revision === revision))),
    );
    return (
      <section>
        <h2 class="text-xl font-semibold">
          {t("history")} {revision > 0 && " · v" + revision}
        </h2>
        {item && (
          <a class="underline" href={"/items/" + item}>
            {t("question")}
          </a>
        )}
        {view.itemHeld && (
          <p role="status">
            {t("held")} · {t("contact")}
          </p>
        )}
        {item && !exact && (
          <p>{t(view.restricted ? "private" : books.length ? "earlier" : "none")}</p>
        )}
        {books.map((b) => (
          <details key={b.source.assignment} open={!!item}>
            <summary class="cursor-pointer py-2">
              {b.source.title} · {i.formatDateNamed(new Date(b.source.date))}{" "}
              {b.reopened && t("reopened")}
            </summary>
            <History book={b} i={i} />
          </details>
        ))}
      </section>
    );
  }
  function action(task: FollowUp, target?: Target) {
    if (!view) return null;
    const chosen = entries.find((r) => r.task.id === task.id);
    if (!chosen) return null;
    const latest = chosen.book.latest[task.question],
      done = disposition(task);
    const allowed = view.steward;
    const btn = (key: "reteach" | "decline" | "retire" | "approve" | "exception" | "reinstate") => (
      <Button
        type="button"
        disabled={!note.trim()}
        onClick={() =>
          run({
            action: key === "reteach" ? "teach" : key,
            ids: [task.id],
            note,
            target,
            revisionId: latest?.revisionId,
          })
        }
      >
        {t(key === "reteach" ? "teach" : key)}
      </Button>
    );
    return (
      <section class="space-y-4 border-t border-base-300 py-4">
        <h3 class="text-lg font-semibold">
          {chosen.book.source.title} · #{chosen.position} · {t(task.decision)}
        </h3>
        <p>
          {chosen.outcome} · {latest?.title} · v{task.revision}
        </p>
        <div class="flex flex-wrap gap-4">
          <a class="underline" href={"/items/" + task.question + "/edit"}>
            {t("edit")}
          </a>
          {latest && latest.revision > task.revision && (
            <a
              class="underline"
              href={
                "/items/" +
                task.question +
                "?compare=" +
                task.revision +
                "&compareTo=" +
                latest.revision +
                "#comparison"
              }
            >
              {t("compare")}
            </a>
          )}
        </div>
        <div class="grid gap-6 lg:grid-cols-2">
          {[...new Set([task.revision, latest?.revision])].map(
            (n) =>
              n && (
                <div class="min-w-0" key={task.question + n}>
                  <h4 class="font-medium">
                    {t(n === task.revision ? "original" : "latest")} · v{n}
                  </h4>
                  <BankQuestionPreview
                    itemId={task.question}
                    revision={n}
                    playerCatalog={props.playerCatalog}
                    payload={props.payload}
                  />
                </div>
              ),
          )}
        </div>
        {task.entries.map((e, n) => (
          <p class="break-words" key={n}>
            {t(e.action)} · {view.members[e.by] ?? e.by} · {i.formatDateNamed(new Date(e.at))}{" "}
            {e.owner && " · " + (view.members[e.owner] ?? e.owner) + " · " + e.due}{" "}
            {e.replacement && " · v" + e.replacement.revision}{" "}
            {e.target && " · " + e.target.placement} {e.note}
          </p>
        ))}
        {task.decision !== "retain" &&
          (!done || done.action === "retire" || done.action === "approve") && (
            <>
              <label class="block">
                {t("note")}
                <Textarea
                  maxLength={2048}
                  value={note}
                  onInput={(e) => write(e.currentTarget.value)}
                />
              </label>
              <div class="flex flex-wrap gap-3">
                {task.decision === "revise" &&
                  latest &&
                  latest.revision > task.revision &&
                  done?.replacement?.revisionId !== latest.revisionId &&
                  (latest.author === view.actor ? <p>{t("independent")}</p> : btn("approve"))}
                {task.decision === "reteach" &&
                  !done &&
                  (allowed || chosen.owner?.owner === view.actor) &&
                  btn("reteach")}
                {allowed &&
                  task.decision === "retire" &&
                  (!done ? btn("retire") : done.action === "retire" && btn("reinstate"))}
                {allowed && !done && btn("decline")}
                {allowed && target && done?.action !== "retire" && btn("exception")}
              </div>
            </>
          )}
      </section>
    );
  }
  const [target, place] = useState<Target>();
  const selectedSource = view?.sources.find(
    (s) => s.assignment === source?.assignment && s.publish === source.publish,
  );
  return (
    <main class="space-y-6 text-sm">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-2xl font-semibold">{t("title")}</h1>
        {exam && (
          <a class="underline" href={"/assessments/" + exam}>
            {t("exam")}
          </a>
        )}
        {view && (
          <Button
            disabled={busy || !view.books.length}
            onClick={() => {
              const win = window.open("", "_blank");
              if (win) run({ action: "inspect" }, win);
              else tell("error");
            }}
          >
            {t("print")}
          </Button>
        )}
      </div>
      <p role="status" aria-live="polite">
        {message && t(message)} {view?.offline && t("unavailable")}
      </p>
      {busy && <progress class="w-full" aria-label={t("refresh")} />}
      {view && (
        <fieldset disabled={busy} class="min-w-0 space-y-6">
          {!item && (
            <section class="space-y-3 border-y border-base-300 py-4">
              <p>
                {t("account")} · <code class="select-all break-all">{view.actor}</code>
              </p>
              <p>{t("share")}</p>
              <div class="flex flex-wrap items-end gap-3">
                <label>
                  {t("source")}
                  <Select
                    aria-label={t("source")}
                    value={selectedSource?.assignment ?? ""}
                    onChange={(e) => {
                      choose(view.sources.find((s) => s.assignment === e.currentTarget.value));
                      set({ ...view, preview: undefined });
                      tell("");
                    }}
                  >
                    <option value="">—</option>
                    {view.sources.map((s) => (
                      <option value={s.assignment} key={s.publish + s.assignment}>
                        {s.title} · {i.formatDateNamed(new Date(s.date))} · {s.version} ·{" "}
                        {s.assignment}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button
                  disabled={!selectedSource}
                  onClick={() =>
                    selectedSource &&
                    run({
                      action: "preview",
                      assignment: selectedSource.assignment,
                      publish: selectedSource.publish,
                    })
                  }
                >
                  {t("preview")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    run(
                      selectedSource
                        ? {
                            action: "preview",
                            assignment: selectedSource.assignment,
                            publish: selectedSource.publish,
                          }
                        : { action: "inspect" },
                    )
                  }
                >
                  {t("refresh")}
                </Button>
              </div>
              {selectedSource && view.preview && (
                <>
                  <HistoryTable i={i} evidence={view.preview} />
                  <Button
                    onClick={() =>
                      run({
                        action: "import",
                        assignment: selectedSource.assignment,
                        publish: selectedSource.publish,
                        snapshot: view.preview?.id,
                      })
                    }
                  >
                    {t("import")}
                  </Button>
                </>
              )}
            </section>
          )}
          {view.blocked.length > 0 && (
            <section>
              <h2 class="text-lg font-semibold">{t("held")}</h2>
              {view.blocked.map((b) => (
                <p key={b.id + b.position}>
                  #{b.position} · v{b.revision} · {t(b.retired ? "retired" : "held")}{" "}
                  {entries.some((r) => r.task.id === b.id) ? (
                    <Button
                      variant="text"
                      onClick={() => {
                        filterBy({
                          due: "",
                          source: "",
                          outcome: "",
                          state: "",
                          owner: "",
                          decision: "",
                        });
                        place(b.target);
                        show(b.id);
                      }}
                    >
                      {t("review")}
                    </Button>
                  ) : (
                    t("contact")
                  )}
                </p>
              ))}
            </section>
          )}
          {item && history()}
          <section class="space-y-3">
            <h2 class="text-xl font-semibold" tabIndex={-1} ref={heading}>
              {t("title")} · {rows.length}
            </h2>
            <div class="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {menu(
                "source",
                view.books.map((b) => [
                  b.source.assignment,
                  b.source.title + " · " + i.formatDateNamed(new Date(b.source.date)),
                ]),
              )}
              {menu("owner", Object.entries(view.members))}
              {menu(
                "due",
                [...new Set(entries.flatMap((r) => (r.owner?.due ? [r.owner.due] : [])))]
                  .sort()
                  .map((day) => [day, day]),
              )}
              {menu(
                "outcome",
                [...new Set(entries.map((r) => r.outcome).filter(Boolean))].map((o) => [o, o]),
              )}
              {menu(
                "state",
                ["open", "closed", "retired"].map((s) => [s, t(s)]),
              )}
              {menu(
                "decision",
                ["revise", "retire", "reteach", "retain"].map((d) => [d, t(d)]),
              )}
            </div>
            {view.steward && selected.length > 0 && (
              <div class="flex flex-wrap items-end gap-3 border-b border-base-300 pb-3">
                <label>
                  {t("owner")}
                  <Select value={owner} onChange={(e) => assign(e.currentTarget.value)}>
                    <option value="">—</option>
                    {Object.entries(view.members).map(([id, name]) => (
                      <option value={id} key={id}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  {t("due")}
                  <Input type="date" value={due} onInput={(e) => date(e.currentTarget.value)} />
                </label>
                <Button
                  disabled={!owner || !due}
                  onClick={() => run({ action: "assign", owner, due, note: "", ids: selected })}
                >
                  {t("assign")} ({selected.length})
                </Button>
                <p>{t("sourceAccess")}</p>
              </div>
            )}
            {!rows.length && <p>{t("empty")}</p>}
            <ul class="max-h-80 divide-y divide-base-200 overflow-auto">
              {rows.map((r) => (
                <li key={r.task.id} class="flex flex-wrap items-center gap-3 py-2">
                  {view.steward && status(r.task) === "open" && (
                    <Checkbox
                      aria-label={t("assign") + " #" + r.position}
                      checked={selected.includes(r.task.id)}
                      onChange={(e) =>
                        select(
                          e.currentTarget.checked
                            ? [...selected, r.task.id]
                            : selected.filter((id) => id !== r.task.id),
                        )
                      }
                    />
                  )}
                  <Button
                    variant="text"
                    onClick={() => {
                      place(undefined);
                      show(r.task.id);
                    }}
                  >
                    {r.book.source.title} · #{r.position} · v{r.task.revision} ·{" "}
                    {t(r.task.decision)}
                  </Button>
                  <span>
                    {r.outcome} · {t(status(r.task))}
                  </span>
                  {r.owner?.owner && (
                    <span>
                      {view.members[r.owner.owner] ?? r.owner.owner} · {r.owner.due}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {row && (
              <>
                <Button
                  variant="ghost"
                  onClick={() => {
                    place(undefined);
                    show(rows[(rows.indexOf(row) + 1) % rows.length].task.id);
                  }}
                >
                  {t("next")}
                </Button>
                {action(row.task, target)}
              </>
            )}
          </section>
          {!item && history()}
        </fieldset>
      )}
    </main>
  );
}
