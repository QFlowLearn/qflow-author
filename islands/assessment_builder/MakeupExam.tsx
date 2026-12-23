import { followUpHref } from "../../lib/post_exam.ts";
import { EvidenceSummary } from "./EvidenceSummary.tsx";
import { assessBlueprintCoverage } from "../../lib/assessment_blueprint.ts";
import { assessmentQuestionAnchor } from "../../lib/assessment_content.ts";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { useI18n } from "../../lib/i18n/context.tsx";
import { uiEvent } from "../../lib/client/ui_event.ts";
import { ASSESSMENT_TOOL_IDS, assessmentToolHref } from "../../lib/assessment_authoring_tool.ts";
import {
  type MakeupCommand,
  type MakeupResponse,
  type MakeupView,
  type MakeupReference,
  type Candidate,
  type Revision,
  compareMakeup,
  totalPoints,
  suggestMakeup,
  sameQuestion,
  overlap,
} from "../../lib/assessment_makeup.ts";
import { targetLabel, type BlueprintBankContext } from "./BankQuestionChooser.tsx";
import { MakeupReport, printMakeup, dateLabel, formatPoints } from "./MakeupReport.tsx";
import BankQuestionPreview from "./BankQuestionPreview.tsx";
import Button from "../../components/ui/Button.tsx";
import Checkbox from "../../components/ui/Checkbox.tsx";
import Input from "../../components/ui/Input.tsx";
import Select from "../../components/ui/Select.tsx";

export default function MakeupExam({
  assessmentId,
  bank,
  onClose,
}: {
  assessmentId: string;
  bank: BlueprintBankContext;
  onClose: () => void;
}) {
  const i = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState<MakeupReference>();
  const sourceCoverage = useMemo(
    () => source && assessBlueprintCoverage(source.blueprint, source.slots),
    [source],
  );
  const sourceInvalid = Boolean(
    sourceCoverage?.unknownTarget || sourceCoverage?.incompatibleQuestionType,
  );
  const [view, setView] = useState<MakeupView>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [group, setGroup] = useState("");
  const [bankPage, setBankPage] = useState<{
    items: Candidate[];
    page: number;
    query: string;
    more: boolean;
  }>();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [choices, setChoices] = useState(new Map<string, Candidate>());
  const [confirmed, setConfirmed] = useState(false);
  const [review, setReview] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState("");
  const [focus, setFocus] = useState<string>();
  const comparison = useMemo(() => view && compareMakeup(view), [view]);
  const available = useMemo(() => {
    const chosen = [...choices.values()];
    return (
      bankPage?.items.filter((item) => !item.held && !chosen.some((c) => sameQuestion(item, c))) ??
      []
    );
  }, [bankPage, choices]);
  const target = comparison?.targets.find((t) => t.id === group);
  const rows = target?.matched ?? [];
  const pending = rows.filter((r) => selected.has(r.id));
  const pts = (n: number | null) => formatPoints(i, n);
  const label = (r: Revision) => r.title + " · v" + r.revision + " · " + pts(r.points);
  const statuses = {
    shared: i.t("imports.makeup.shared"),
    unchecked: i.t("imports.makeup.unchecked"),
    distinct: i.t("imports.makeup.distinct"),
  };
  function reset() {
    setGroup("");
    setSelected(new Set());
    setChoices(new Map());
    setConfirmed(false);
    setReview("");
    setPreview("");
    setReason("");
    setInvalid(undefined);
    setFailed(false);
    setQuery("");
    setBankPage(undefined);
  }
  function close() {
    if (busy) return;
    dialog.current?.close();
    onClose();
    if (changed) location.reload();
  }
  useEffect(() => {
    if (focus) {
      const dest = dialog.current?.querySelector<HTMLElement>('[data-focus="' + focus + '"]');
      dest?.focus();
      setFocus(undefined);
    }
  }, [focus]);
  async function request(command: MakeupCommand, printWindow?: Window) {
    setBusy(true);
    setFailed(false);
    setInvalid(undefined);
    try {
      const response = await fetch("/api/assessments/" + assessmentId + "/makeup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const result: MakeupResponse = await response.json();
      if (result.kind === "invalid") {
        setFailed(true);
        printWindow?.close();
        setInvalid(result.id);
        if (result.id) setFocus(result.id);
        return;
      }
      if (!response.ok) throw Error("Makeup unavailable");
      if (result.kind === "created") {
        location.assign(assessmentToolHref(result.id, ASSESSMENT_TOOL_IDS.plan) + "#makeup");
        return;
      }
      if (result.kind === "source") {
        setSource(result.source);
        setName(result.source.title + " · " + i.t("imports.makeup.open"));
        return;
      }
      if (result.kind === "view") {
        setView(result.view);
        if (printWindow) printMakeup(printWindow, result.view, i);
        if (command.action === "apply" || command.action === "review") {
          if (command.action === "apply") setChanged(true);
          reset();
          const next = compareMakeup(result.view).rows.find(
            (r) => r.status !== "distinct" && !r.review,
          );
          setFocus(next?.id ?? "summary");
        }
      }
      if (result.kind === "bank" && command.action === "search" && view) {
        setBankPage({ ...result, page: command.page, query: command.query });
        setChoices(
          suggestMakeup(
            view,
            pending,
            result.items,
            command.query === bankPage?.query ? choices : undefined,
          ),
        );
        setConfirmed(false);
        setFocus("batch");
      }
    } catch {
      printWindow?.close();
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const start = useRef(uiEvent(() => request({ action: "inspect" })));
  useEffect(() => {
    dialog.current?.showModal();
    start.current();
  }, []);
  function openGroup(id: string, slot?: string) {
    reset();
    setGroup(id);
    const matched = comparison?.targets.find((t) => t.id === id)?.matched ?? [];
    setSelected(
      new Set(
        slot
          ? [slot]
          : matched.filter((r) => !r.review && r.status !== "distinct").map((r) => r.id),
      ),
    );
    setFocus("batch");
  }
  function search(page: number, term = query) {
    return request({ action: "search", query: term, page, targetId: group });
  }
  function changeChoice(id: string, choice?: Candidate) {
    const next = new Map(choices);
    if (choice) next.set(id, choice);
    else next.delete(id);
    setChoices(next);
    setConfirmed(false);
    setInvalid(undefined);
  }
  function toggle(id: string) {
    const ids = new Set(selected);
    if (ids.has(id)) {
      ids.delete(id);
      changeChoice(id);
    } else ids.add(id);
    setSelected(ids);
  }
  function player(r: Revision) {
    return (
      <div key={r.revisionId} class="min-w-0">
        <h5 class="font-semibold">{label(r)}</h5>
        <BankQuestionPreview
          itemId={r.itemId}
          revision={r.revision}
          payload={bank.payload}
          playerCatalog={bank.playerCatalog}
        />
      </div>
    );
  }
  return (
    <dialog
      ref={dialog}
      aria-label={i.t("imports.makeup.open")}
      class="m-auto max-h-[92dvh] w-[min(96vw,66rem)] overflow-y-auto rounded-xl bg-base-100 p-5 text-sm text-base-content shadow-xl backdrop:bg-black/40"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header class="sticky -top-5 z-10 mb-4 flex items-center justify-between gap-3 border-b border-base-300 bg-base-100 py-3">
        <h2 tabIndex={-1} data-focus="summary" class="text-xl font-semibold">
          {i.t("imports.makeup.open")}
        </h2>
        <div class="flex flex-wrap gap-2">
          {view && !target && (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={uiEvent(async () => {
                const win = window.open("", "_blank");
                if (!win) {
                  setFailed(true);
                  return;
                }
                await request({ action: "inspect" }, win);
              })}
            >
              {i.t("imports.makeup.print")}
            </Button>
          )}
          <Button type="button" size="sm" disabled={busy} onClick={close}>
            {i.t("imports.blueprint.cancelBank")}
          </Button>
        </div>
      </header>
      {busy && <progress class="w-full" />}
      {failed && (
        <p role="alert" class="ds-alert ds-alert-error">
          {i.t("imports.blueprint.bankFailed")}
        </p>
      )}
      <fieldset disabled={busy} class="min-w-0 space-y-4">
        {source && (
          <>
            <h3 class="font-semibold">
              {i.t("imports.makeup.source", {
                title: source.title,
                date: dateLabel(i, source.updatedAt),
              })}
            </h3>
            <p>
              {i.t("imports.blueprint.count")} · {source.slots.length} ·{" "}
              {i.t("imports.blueprint.points")} · {pts(totalPoints(source.slots))}
            </p>
            <p>{i.t("imports.makeup.capture")}</p>
            {sourceCoverage && (sourceInvalid || sourceCoverage.unassigned > 0) && (
              <p role="status">
                {i.t("imports.blueprint.exceptions", {
                  unassigned: sourceCoverage.unassigned,
                  invalid: sourceCoverage.unknownTarget,
                  wrong: sourceCoverage.incompatibleQuestionType,
                })}{" "}
                {sourceInvalid && i.t("imports.makeup.invalid")}
              </p>
            )}
            <label class="block">
              {i.t("imports.makeup.name")}
              <Input value={name} maxLength={200} onInput={(e) => setName(e.currentTarget.value)} />
            </label>
            <Button
              type="button"
              variant="primary"
              disabled={sourceInvalid || !name.trim() || name.length > 200 || !source.slots.length}
              onClick={uiEvent(() => request({ action: "create", title: name }))}
            >
              {i.t("imports.makeup.create")}
            </Button>
          </>
        )}
        {view && comparison && !target && (
          <>
            <MakeupReport view={view} i={i} select={openGroup} />
            {comparison.rows.some(
              (r) =>
                r.status !== "distinct" ||
                r.repeated ||
                !comparison.targets.some((t) => t.matched.includes(r)),
            ) && <h3 class="font-semibold">{i.t("imports.makeup.review")}</h3>}
            <ul class="divide-y divide-base-300">
              {comparison.rows.map((r) => {
                const t = comparison.targets.find((t) => t.matched.includes(r));
                if (r.status === "distinct" && t && !r.repeated) return null;
                return (
                  <li key={r.id} class="space-y-2 py-3" tabIndex={-1} data-focus={r.id}>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <strong>
                          #{r.number} · {r.section} · {label(r)}
                        </strong>
                        <p>
                          {t ? (
                            targetLabel(i, t)
                          ) : (
                            <Button
                              type="button"
                              variant="text"
                              onClick={() => {
                                const id = assessmentQuestionAnchor(r.id);
                                close();
                                location.hash = id;
                                document.getElementById(id)?.focus();
                              }}
                            >
                              {i.t("imports.makeup.invalid")}
                            </Button>
                          )}{" "}
                          · {statuses[r.status]}{" "}
                          {r.reusedMaterial.length > 0 && (
                            <span>
                              {" "}
                              · {i.t("imports.group.reused")} {r.reusedMaterial.length}
                            </span>
                          )}{" "}
                          {r.repeated && i.t("imports.makeup.repeat")}
                        </p>
                      </div>
                      <div class="flex flex-wrap gap-2">
                        {t && (
                          <Button size="sm" type="button" onClick={() => openGroup(t.id, r.id)}>
                            {i.t("imports.blueprint.replace")}
                          </Button>
                        )}
                        {r.status !== "distinct" && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              setReview(review === r.id ? "" : r.id);
                              setReason("");
                            }}
                          >
                            {r.status === "shared"
                              ? i.t("imports.makeup.approve")
                              : i.t("imports.makeup.inspect")}
                          </Button>
                        )}
                      </div>
                    </div>
                    {r.review && (
                      <p>
                        {r.review.kind === "shared"
                          ? i.t("imports.makeup.approved")
                          : i.t("imports.makeup.reviewed")}{" "}
                        · {r.review.reason} · {r.review.actor} · {dateLabel(i, r.review.at)}
                      </p>
                    )}
                    {review === r.id && (
                      <>
                        {player(r)}
                        <details>
                          <summary>{i.t("imports.makeup.original")}</summary>
                          {view.reference.slots.map((s, index) => (
                            <details
                              key={s.id}
                              onToggle={(e) => {
                                if (e.currentTarget.open) setPreview(s.id);
                              }}
                            >
                              <summary>
                                #{index + 1} · {label(s)}
                              </summary>
                              {preview === s.id && player(s)}
                            </details>
                          ))}
                        </details>
                        <label>
                          {i.t("imports.makeup.reason")}
                          <Input
                            value={reason}
                            maxLength={500}
                            onInput={(e) => setReason(e.currentTarget.value)}
                          />
                        </label>
                        <Button
                          type="button"
                          size="sm"
                          disabled={!reason.trim()}
                          onClick={uiEvent(() =>
                            request({
                              action: "review",
                              id: r.id,
                              revisionId: r.revisionId,
                              reason,
                            }),
                          )}
                        >
                          {i.t("imports.makeup.save")}
                        </Button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {view && target && (
          <>
            <Button
              type="button"
              variant="text"
              onClick={() => {
                reset();
                setFocus("summary");
              }}
            >
              {i.t("imports.makeup.back")}
            </Button>
            <h3 tabIndex={-1} data-focus="batch" class="font-semibold">
              {targetLabel(i, target)}
            </h3>
            <Button
              href={
                "/items/requests?" + new URLSearchParams({ exam: assessmentId, target: target.id })
              }
            >
              {i.t("imports.request.open")}
            </Button>
            <Button href={"/items/programs?exam=" + assessmentId}>
              {i.t("imports.program.open")}
            </Button>
            <div class="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setSelected(new Set(rows.map((r) => r.id)));
                  setConfirmed(false);
                }}
              >
                {i.t("imports.makeup.all")}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setSelected(new Set());
                  setChoices(new Map());
                  setConfirmed(false);
                }}
              >
                {i.t("imports.makeup.clear")}
              </Button>
              {i.t("imports.makeup.selected", { count: selected.size })}
            </div>
            <form
              class="flex flex-wrap gap-2"
              onSubmit={uiEvent(async (e) => {
                e.preventDefault();
                if (selected.size) await search(0);
              })}
            >
              <Input
                class="min-w-0 flex-1"
                type="search"
                maxLength={200}
                aria-label={i.t("imports.blueprint.search")}
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
              <Button size="sm" type="submit" disabled={!selected.size}>
                {i.t("imports.blueprint.find")}
              </Button>
            </form>
            {bankPage && (
              <>
                <p role="status">
                  {i.t("imports.makeup.proposed", { count: choices.size, selected: selected.size })}
                </p>
                {bankPage.items.some((c) => c.held) && (
                  <details>
                    <summary>
                      {i.t("imports.follow.held")} ({bankPage.items.filter((c) => c.held).length})
                    </summary>
                    {bankPage.items
                      .filter((c) => c.held)
                      .map((c) => (
                        <p key={c.revisionId}>
                          <a
                            class="underline"
                            target="_blank"
                            rel="noopener"
                            href={followUpHref(undefined, c.itemId, c.revision)}
                          >
                            {label(c)}
                          </a>
                        </p>
                      ))}
                  </details>
                )}
                {!bankPage.items.length && <p>{i.t("imports.blueprint.empty")}</p>}
                {bankPage.page > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={uiEvent(() => search(bankPage.page - 1, bankPage.query))}
                  >
                    {i.t("imports.blueprint.previous")}
                  </Button>
                )}
                {bankPage.more && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={uiEvent(() => search(bankPage.page + 1, bankPage.query))}
                  >
                    {i.t("imports.blueprint.next")}
                  </Button>
                )}
                <MakeupReport view={view} choices={choices} i={i} />
              </>
            )}
            <ul class="divide-y divide-base-300">
              {rows.map((r, index) => {
                const candidate = choices.get(r.id);
                const options = candidate ? [candidate, ...available] : available;
                return (
                  <li key={r.id} class="space-y-2 py-3" tabIndex={-1} data-focus={r.id}>
                    {rows[index - 1]?.sectionId !== r.sectionId && (
                      <h4 class="font-semibold">{r.section}</h4>
                    )}
                    <div class="grid items-center gap-3 sm:grid-cols-2">
                      <label class="flex items-center gap-2">
                        <Checkbox checked={selected.has(r.id)} onChange={() => toggle(r.id)} />#
                        {r.number} · {r.section} · {label(r)}
                      </label>
                      {bankPage && selected.has(r.id) && (
                        <Select
                          aria-label={i.t("imports.makeup.replace", { number: r.number })}
                          value={candidate?.revisionId ?? ""}
                          onChange={(e) =>
                            changeChoice(
                              r.id,
                              options.find((c) => c.revisionId === e.currentTarget.value),
                            )
                          }
                        >
                          <option value="">{i.t("imports.makeup.keep")}</option>
                          {options.map((c) => (
                            <option key={c.revisionId} value={c.revisionId}>
                              {label(c)}
                            </option>
                          ))}
                        </Select>
                      )}
                    </div>
                    {invalid === r.id && <p role="alert">{i.t("imports.makeup.unavailable")}</p>}
                    {candidate && (
                      <>
                        <EvidenceSummary
                          lazy
                          item={candidate.itemId}
                          revision={candidate.revision}
                        />
                        <p>
                          {candidate.verified
                            ? i.t("imports.blueprint.verified")
                            : i.t("imports.blueprint.review")}{" "}
                          · {statuses[overlap(view.reference.slots, candidate)]}
                        </p>
                        <Button
                          type="button"
                          variant="text"
                          onClick={() => setPreview(preview === r.id ? "" : r.id)}
                        >
                          {i.t("imports.blueprint.preview")} #{r.number}
                        </Button>
                        {preview === r.id && (
                          <div class="grid gap-4 md:grid-cols-2">
                            {player(r)}
                            {player(candidate)}
                          </div>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {choices.size > 0 && (
              <>
                <label class="flex items-center gap-2">
                  <Checkbox
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.currentTarget.checked)}
                  />
                  {i.t("imports.makeup.confirm", { target: targetLabel(i, target) })}
                </label>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!confirmed}
                  onClick={uiEvent(() =>
                    request({
                      action: "apply",
                      changes: rows.flatMap((r) => {
                        const choice = choices.get(r.id);
                        return choice
                          ? [
                              {
                                id: r.id,
                                original: r.revisionId,
                                revisionId: choice.revisionId,
                                confirmed: true as const,
                              },
                            ]
                          : [];
                      }),
                    }),
                  )}
                >
                  {i.t("imports.makeup.apply", { count: choices.size })}
                </Button>
              </>
            )}
          </>
        )}
      </fieldset>
    </dialog>
  );
}
