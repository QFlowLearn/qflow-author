import { GroupStimuli } from "./assessment_builder/GroupStimuli.tsx";
import { useState } from "preact/hooks";
import { useI18n } from "../lib/i18n/context.tsx";

import Button from "../components/ui/Button.tsx";
import Input from "../components/ui/Input.tsx";

import Textarea from "../components/ui/Textarea.tsx";
import BankQuestionPreview, {
  type BankPreviewContext,
} from "./assessment_builder/BankQuestionPreview.tsx";
import {
  assignmentHref,
  type Brief,
  type Detail,
  type Row,
  type Workspace,
} from "../lib/question_requests.ts";
import { useLabels, Fields, type Run } from "./RequestPlan.tsx";
export function Work(
  props: BankPreviewContext & { row: Row; view: Workspace; detail: Detail; run: Run },
) {
  const { row: s, view, detail: d, run } = props;
  const t = useLabels(),
    i = useI18n(),
    who = (id: string) => view.members[id] ?? id;
  const [note, write] = useState(""),
    [rationale, explain] = useState(""),
    [reference, cite] = useState(""),
    [term, search] = useState(""),
    [page, move] = useState(0),
    [revision, pick] = useState("");
  const [brief, edit] = useState<Brief>({
    writer: s.writer,
    reviewer: s.reviewer,
    due: s.due,
    instructions: s.instructions,
  });
  const [reveal, show] = useState(false);
  const ref = { id: d.id, slot: s.id },
    latest = s.attempts.at(-1),
    writer = view.actor === s.writer;
  const choices = view.candidates;
  const candidate = choices?.find((c) => c.revisionId === revision);
  const work = ["writing", "returned", "declined"].includes(s.stage);
  const reviewing = s.stage === "pending" && s.reviewer === view.actor && !!latest;
  const preview = (itemId: string, revision: number, hidden = false) => (
    <BankQuestionPreview
      itemId={itemId}
      revision={revision}
      payload={props.payload}
      playerCatalog={props.playerCatalog}
      hideAnswer={hidden}
    />
  );
  function find(n: number) {
    move(n);
    pick("");
    run({ action: "search", ...ref, query: term, page: n });
  }
  return (
    <section class="space-y-4 rounded-lg border border-base-300 p-5">
      <h3 tabIndex={-1} id="current-contribution" class="text-lg font-semibold">
        {t("instructions")} · {who(s.writer)} · {s.due}
      </h3>
      <p class="whitespace-pre-wrap">{s.instructions}</p>
      {d.context && (
        <section>
          <h4>
            {d.context.title} · r{d.context.revision} · #{d.context.index}
          </h4>
          <GroupStimuli items={d.context.stimuli} />
        </section>
      )}
      <p>
        {t("reviewer")} · {who(s.reviewer)} {d.rationale && " · " + t("require")}
      </p>
      {s.withdrawn && <p>{s.withdrawn}</p>}
      {d.manager && (
        <>
          <details>
            <summary class="cursor-pointer">{t("revise")}</summary>
            <div class="grid gap-3 sm:grid-cols-3">
              {latest ? (
                <label>
                  {t("due")}
                  <Input
                    type="date"
                    value={brief.due}
                    onInput={(e) => edit({ ...brief, due: e.currentTarget.value })}
                  />
                </label>
              ) : (
                <Fields members={view.members} line={brief} update={edit} />
              )}
              <Button onClick={() => run({ action: "revise", ...ref, brief })}>
                {t("update")}
              </Button>
            </div>
          </details>
          {d.issued && !s.withdrawn && (
            <details>
              <summary class="cursor-pointer">{t("reminder")}</summary>
              <Textarea
                readOnly
                onFocus={(e) => e.currentTarget.select()}
                value={[
                  d.title,
                  d.target.outcomeTitle,
                  t(s.stage),
                  d.slots.filter(
                    (other) =>
                      other.writer === s.writer && ["writing", "returned"].includes(other.stage),
                  ).length +
                    " " +
                    t("needed"),
                  t("due") + " " + s.due,
                  location.origin + assignmentHref(d.id),
                ].join(" · ")}
              />
            </details>
          )}
        </>
      )}
      {s.attempts.map((a, n) => (
        <article key={a.revisionId} class="space-y-2 border-t border-base-300 py-3">
          <h4 class="font-semibold">
            <a class="underline" href={"/items/" + a.itemId} target="_blank" rel="noopener">
              {a.title} · r{a.revision}
            </a>{" "}
            · {who(a.author)} · {a.points ?? "—"} {t("pts")}
          </h4>
          <p>
            {t("submit")} · {who(a.by)} · {i.formatDateNamed(new Date(a.at))}
          </p>
          {a === latest ? (
            preview(a.itemId, a.revision, reviewing && !reveal)
          ) : (
            <details>
              <summary>{t("previous")}</summary>
              {preview(a.itemId, a.revision)}
            </details>
          )}
          {a === latest && reviewing && !reveal ? (
            <Button onClick={() => show(true)}>{t("reveal")}</Button>
          ) : (
            <>
              <p>{a.rationale}</p>
              <p>{a.reference}</p>
              {a.decision && (
                <p>
                  {t(a.decision.kind)} · {who(a.decision.by)} ·{" "}
                  {i.formatDateNamed(new Date(a.decision.at))} · {a.decision.note}
                </p>
              )}
              {n === s.attempts.length - 1 && s.bankState && (
                <p>
                  {t("bank")} · {t(s.bankState)} · {s.bankReviewer && who(s.bankReviewer)} ·{" "}
                  {s.bankNote}
                </p>
              )}
            </>
          )}
        </article>
      ))}
      {d.issued && work && (writer || d.manager) && (
        <>
          <div class="flex flex-wrap gap-3">
            {writer && !s.draft && !latest && (
              <Button onClick={() => run({ action: "start", ...ref })}>{t("start")}</Button>
            )}
            {writer && s.draft && !s.published && (
              <Button href={"/items/drafts/" + s.draft} target="_blank" rel="noopener">
                {t("editor")}
              </Button>
            )}
            {writer && (s.published || latest) && (
              <Button
                href={"/items/" + (s.published ?? latest?.itemId) + "/edit"}
                target="_blank"
                rel="noopener"
              >
                {t("edit")}
              </Button>
            )}
            {writer && s.draft && (
              <Button onClick={() => run({ action: "inspect", id: d.id })}>{t("reload")}</Button>
            )}
          </div>
          {(d.reuse || s.published) && (
            <>
              {d.reuse && (
                <label>
                  {t("search")}
                  <Input value={term} onInput={(e) => search(e.currentTarget.value)} />
                </label>
              )}
              <Button onClick={() => find(0)}>{t("choose")}</Button>
              {choices && (
                <div class="space-y-3">
                  {!choices.length && <p>{t("empty")}</p>}
                  {choices.map((c) => (
                    <label class="block" key={c.revisionId}>
                      <input
                        type="radio"
                        name="candidate"
                        checked={revision === c.revisionId}
                        onChange={() => pick(c.revisionId)}
                      />{" "}
                      {c.title} · r{c.revision} ·{" "}
                      {i.t("items.detail.questionType", { type: c.type })} · {c.points ?? "—"}{" "}
                      {t("pts")} · {who(c.author)}
                    </label>
                  ))}
                  {page > 0 && <Button onClick={() => find(page - 1)}>{t("back")}</Button>}
                  {choices.length === 15 && (
                    <Button onClick={() => find(page + 1)}>{t("next")}</Button>
                  )}
                  {candidate && (
                    <>
                      {preview(candidate.itemId, candidate.revision)}
                      <label>
                        {t("why")}
                        <Textarea
                          value={rationale}
                          onInput={(e) => explain(e.currentTarget.value)}
                        />
                      </label>
                      <label>
                        {t("reference")}
                        <Input value={reference} onInput={(e) => cite(e.currentTarget.value)} />
                      </label>
                      <Button
                        variant="primary"
                        disabled={d.rationale && !rationale.trim()}
                        onClick={() =>
                          run({
                            action: "submit",
                            ...ref,
                            rationale,
                            reference,
                            revisionId: revision,
                          })
                        }
                      >
                        {t("submit")} r{candidate.revision}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
      {((reviewing && reveal) || (!latest && !s.withdrawn && (d.manager || writer))) && (
        <label>
          {t("note")}
          <Textarea value={note} onInput={(e) => write(e.currentTarget.value)} />
        </label>
      )}
      {!latest && !s.withdrawn && (writer || d.manager) && (
        <Button disabled={!note.trim()} onClick={() => run({ action: "withdraw", ...ref, note })}>
          {t("withdraw")}
        </Button>
      )}
      {reviewing && latest && reveal && (
        <div class="flex flex-wrap gap-3">
          {(["approve", "return", "decline"] as const).map((kind) => (
            <Button
              key={kind}
              variant={kind === "approve" ? "primary" : "default"}
              disabled={kind === "approve" ? !!s.reason : !note.trim()}
              onClick={() =>
                run({ action: "decide", ...ref, kind, note, revisionId: latest.revisionId })
              }
            >
              {t(kind)}
            </Button>
          ))}
        </div>
      )}
      {d.manager && latest?.decision?.kind === "approve" && s.stage !== "placed" && (
        <Button onClick={() => run({ action: "reserve", ...ref })}>
          {t(s.spare ? "restore" : "reserve")}
        </Button>
      )}
    </section>
  );
}
