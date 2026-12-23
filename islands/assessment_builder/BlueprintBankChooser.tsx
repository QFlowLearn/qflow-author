import { followUpHref } from "../../lib/post_exam.ts";
import { EvidenceSummary } from "./EvidenceSummary.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { useI18n } from "../../lib/i18n/context.tsx";
import { uiEvent } from "../../lib/client/ui_event.ts";
import Button from "../../components/ui/Button.tsx";
import Input from "../../components/ui/Input.tsx";
import Select from "../../components/ui/Select.tsx";
import Checkbox from "../../components/ui/Checkbox.tsx";
import {
  isBlueprintSurplus,
  previewBlueprintPlacement,
  assessBlueprintCoverage,
} from "../../lib/assessment_blueprint.ts";
import type {
  BlueprintSearch,
  BlueprintSaved,
  BlueprintDestination,
  BlueprintCandidate,
  BlueprintBankCommand,
} from "../../lib/blueprint_bank.ts";
import BankQuestionPreview from "./BankQuestionPreview.tsx";

import { targetLabel, type BlueprintChooserProps } from "./BankQuestionChooser.tsx";

export default function BlueprintBankChooser({
  assessmentId,
  blueprint,
  target,
  bank,
  onClose,
}: BlueprintChooserProps) {
  const i18n = useI18n();
  const modal = useRef<HTMLDialogElement>(null);
  const [showHeld, setShowHeld] = useState(false);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<BlueprintSearch>();
  const [candidate, setCandidate] = useState<BlueprintCandidate>();
  const [previewReady, setPreviewReady] = useState(false);
  const [choice, setChoice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (candidate) heading.current?.focus();
  }, [candidate]);
  const placements = results?.placements ?? [];
  const coverage = assessBlueprintCoverage(blueprint, placements);
  const destinations: { label: string; value: BlueprintDestination }[] = [];
  for (const part of bank.parts) {
    for (const [index, p] of part.placements.entries()) {
      const row = placements.find((entry) => entry.id === p.id);
      if (!row || !isBlueprintSurplus(coverage, row)) continue;
      const source = coverage.targets.find((t) => t.id === row.blueprintTargetId);
      if (source)
        destinations.push({
          label: [
            i18n.t("imports.blueprint.replace"),
            part.title,
            index + 1 + ". " + bank.itemMeta[p.id]?.title,
            targetLabel(i18n, source),
          ].join(" · "),
          value: { partId: part.id, replaceId: p.id },
        });
    }
  }
  for (const part of bank.parts) {
    part.placements.forEach((p, index) =>
      destinations.push({
        label: [
          i18n.t("imports.blueprint.before"),
          part.title,
          index + 1 + ". " + (bank.itemMeta[p.id]?.title ?? i18n.t("imports.blueprint.content")),
        ].join(" · "),
        value: { partId: part.id, beforePlacementId: p.id },
      }),
    );
    destinations.push({
      label: i18n.t("imports.blueprint.end") + " · " + part.title,
      value: { partId: part.id },
    });
  }
  const destination = choice ? destinations[Number(choice)]?.value : undefined;
  const preview =
    candidate &&
    destination &&
    previewBlueprintPlacement(
      blueprint,
      placements,
      { ...candidate, id: destination.replaceId ?? "preview", blueprintTargetId: target.id },
      destination.replaceId,
    );
  async function request(command: BlueprintBankCommand) {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/assessments/" + assessmentId + "/blueprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!response.ok) throw new Error("Blueprint selection unavailable");
      if (command.action === "search") {
        const result: BlueprintSearch = await response.json();
        setResults(result);
        setPage(command.page);
        setSubmitted(command.query);
      } else {
        const saved: BlueprintSaved = await response.json();
        modal.current?.close();
        bank.onSaved(saved);
        onClose(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function search(next: number, term = query) {
    setResults(undefined);
    return request({ action: "search", targetId: target.id, query: term, page: next });
  }
  const initialSearch = useRef(uiEvent(() => search(0)));
  useEffect(() => {
    modal.current?.showModal();
    initialSearch.current();
  }, []);
  const statuses = {
    held: i18n.t("imports.follow.held"),
    verified: i18n.t("imports.blueprint.verified"),
    review: i18n.t("imports.blueprint.review"),
    duplicate: i18n.t("imports.blueprint.duplicate"),
    incompatible: i18n.t("imports.blueprint.incompatible"),
  };
  const formatPoints = (n: number | null) =>
    n === null ? i18n.t("imports.blueprint.unknownPoints") : i18n.formatNumber(n);
  return (
    <dialog
      ref={modal}
      class="m-auto max-h-[90dvh] w-[min(95vw,48rem)] overflow-y-auto rounded-xl bg-base-100 p-5 text-base-content shadow-xl backdrop:bg-black/40"
      aria-label={targetLabel(i18n, target)}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          modal.current?.close();
          onClose(false);
        }
      }}
    >
      <header class="mb-4 flex items-start justify-between gap-3">
        <div>
          <h3 class="font-semibold">{targetLabel(i18n, target)}</h3>
          <p>{i18n.t("imports.blueprint.remaining", { count: target.remaining })}</p>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => {
            modal.current?.close();
            onClose(false);
          }}
        >
          {i18n.t("imports.blueprint.cancelBank")}
        </Button>
      </header>
      {failed && <p role="alert">{i18n.t("imports.blueprint.bankFailed")}</p>}
      {busy && <progress class="w-full" />}
      {!candidate ? (
        <>
          <form
            class="flex gap-2"
            onSubmit={uiEvent(async (event) => {
              event.preventDefault();
              await search(0);
            })}
          >
            <Input
              type="search"
              maxLength={200}
              placeholder={i18n.t("imports.blueprint.find")}
              aria-label={i18n.t("imports.blueprint.find")}
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <Button type="submit" disabled={busy}>
              {i18n.t("imports.blueprint.search")}
            </Button>
          </form>
          {results && (
            <div aria-live="polite">
              {!results.candidates.length && (
                <p class="py-5">{i18n.t("imports.blueprint.empty")}</p>
              )}
              {results.candidates.some((c) => c.status === "held") && (
                <label>
                  <Checkbox
                    checked={showHeld}
                    onChange={(e) => setShowHeld(e.currentTarget.checked)}
                  />{" "}
                  {statuses.held} ({results.candidates.filter((c) => c.status === "held").length})
                </label>
              )}
              {(["verified", "review", "duplicate", "incompatible", "held"] as const).map(
                (status) => {
                  if (status === "held" && !showHeld) return null;
                  const group = results.candidates.filter((c) => c.status === status);
                  return (
                    group.length > 0 && (
                      <section key={status} class="my-4">
                        <h4 class="font-semibold">{statuses[status]}</h4>
                        <ul class="divide-y divide-base-200">
                          {group.map((c) => (
                            <li
                              class="flex items-center justify-between gap-3 py-2"
                              key={c.itemId + c.revision}
                            >
                              <span>
                                {c.title} ·{" "}
                                {i18n.t("imports.blueprint.typeLabel", { type: c.questionType })} ·
                                v{c.revision}
                              </span>
                              {status === "held" && (
                                <a
                                  class="underline"
                                  target="_blank"
                                  rel="noopener"
                                  href={followUpHref(undefined, c.itemId, c.revision)}
                                >
                                  {statuses.held}
                                </a>
                              )}
                              {(status === "verified" || status === "review") && (
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => {
                                    setCandidate(c);
                                    setPreviewReady(false);
                                    setChoice("");
                                    setConfirmed(false);
                                    modal.current?.scrollTo(0, 0);
                                  }}
                                >
                                  {i18n.t("imports.blueprint.preview")}
                                </Button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )
                  );
                },
              )}
              {page > 0 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={uiEvent(() => search(page - 1, submitted))}
                >
                  {i18n.t("imports.blueprint.previous")}
                </Button>
              )}
              {results.more && (
                <Button
                  type="button"
                  size="sm"
                  onClick={uiEvent(() => search(page + 1, submitted))}
                >
                  {i18n.t("imports.blueprint.next")}
                </Button>
              )}
            </div>
          )}
        </>
      ) : (
        <div class="space-y-4">
          <Button
            type="button"
            variant="text"
            disabled={busy}
            onClick={() => setCandidate(undefined)}
          >
            {i18n.t("imports.blueprint.backBank")}
          </Button>
          <h4 ref={heading} tabIndex={-1} class="font-medium">
            {candidate.title} · v{candidate.revision}
          </h4>
          <EvidenceSummary item={candidate.itemId} revision={candidate.revision} />
          <BankQuestionPreview
            onReady={setPreviewReady}
            itemId={candidate.itemId}
            revision={candidate.revision}
            payload={bank.payload}
            playerCatalog={bank.playerCatalog}
          />
          <Select
            aria-label={i18n.t("imports.blueprint.destination")}
            value={choice}
            disabled={busy}
            onChange={(e) => {
              setChoice(e.currentTarget.value);
              setConfirmed(false);
            }}
          >
            <option value="">{i18n.t("imports.blueprint.destination")}</option>
            {destinations.map((d, index) => (
              <option key={index} value={String(index)}>
                {d.label}
              </option>
            ))}
          </Select>
          {preview && destination && (
            <div class="space-y-3">
              <div class="rounded-lg bg-base-200 p-3 tabular-nums" role="status">
                {preview.after.coverage.targets.map((t, i) => {
                  const old = preview.before.coverage.targets[i];
                  return (
                    old.actual !== t.actual && (
                      <p key={t.id}>
                        {targetLabel(i18n, t)} · {old.actual}/{t.count} → {t.actual}/{t.count}
                      </p>
                    )
                  );
                })}
                <p>
                  {i18n.t("imports.blueprint.count")} · {preview.before.count} →{" "}
                  {preview.after.count}
                </p>
                <p>
                  {i18n.t("imports.blueprint.points")} · {formatPoints(preview.before.points)} →{" "}
                  {formatPoints(preview.after.points)}
                </p>
                {destination.replaceId &&
                  !bank.parts
                    .flatMap((p) => p.placements)
                    .some(
                      (p) => p.id === destination.replaceId && "snapshotRev" in p && p.snapshotRev,
                    ) && <p>{i18n.t("imports.blueprint.pin")}</p>}
              </div>
              <label class="flex items-center gap-2">
                <Checkbox
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.currentTarget.checked)}
                />
                {i18n.t("imports.blueprint.confirm", { target: targetLabel(i18n, target) })}
              </label>
              <Button
                type="button"
                variant="primary"
                disabled={!confirmed || busy || !previewReady}
                onClick={uiEvent(() =>
                  request({
                    action: "place",
                    targetId: target.id,
                    itemId: candidate.itemId,
                    revision: candidate.revision,
                    destination,
                    confirmed: true,
                  }),
                )}
              >
                {destination.replaceId
                  ? i18n.t("imports.blueprint.replace")
                  : i18n.t("imports.blueprint.addBank")}
              </Button>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
