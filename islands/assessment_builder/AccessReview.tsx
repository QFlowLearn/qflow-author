import { useEffect, useRef, useState } from "preact/hooks";
import Button from "../../components/ui/Button.tsx";
import Input from "../../components/ui/Input.tsx";
import Textarea from "../../components/ui/Textarea.tsx";
import Select from "../../components/ui/Select.tsx";
import { useI18n } from "../../lib/i18n/context.tsx";
import { assessmentQuestionAnchor } from "../../lib/assessment_content.ts";
import { uiEvent } from "../../lib/client/ui_event.ts";
import {
  accessTargets,
  unsafeDescription,
  type AccessView,
  type ReviewRow,
  type Resolution,
  type Alternative,
} from "../../lib/access_review.ts";

import { listAssessmentExportDestinations } from "../../lib/export/assessment_export_targets.ts";
const destinations = listAssessmentExportDestinations();
function Preview({ row, images = [] }: { row: ReviewRow; images?: Alternative[] }) {
  return (
    <div class="space-y-2 break-words">
      {row.blocks.map((b, n) => {
        const edit = b.index === undefined ? undefined : images[b.index];
        const table = edit?.table ? edit.table.split(/\r?\n/).map((r) => r.split("\t")) : b.table;
        const alt = edit?.alt ?? b.text;
        return (
          <div key={n}>
            {b.response && (
              <input
                type={b.response}
                disabled
                aria-label={unsafeDescription(b.text) ? b.response : b.text || b.response}
                class="me-1 max-w-full"
              />
            )}
            {b.image ? (
              <img
                class="max-h-60 max-w-full"
                src={b.image}
                alt={unsafeDescription(alt) ? "" : alt}
              />
            ) : b.index === undefined && !unsafeDescription(b.text) ? (
              b.text
            ) : null}
            {table && !table.some((r) => r.some(unsafeDescription)) && (
              <div class="overflow-auto">
                <table class="table table-sm">
                  <tbody>
                    {table.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, k) =>
                          j ? (
                            <td key={k}>{c}</td>
                          ) : (
                            <th key={k} scope="col">
                              {c}
                            </th>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
function draft(row: ReviewRow): Resolution {
  const saved =
    row.decision?.resolution ??
    (row.candidate ? { mode: "replace" as const, images: row.candidate } : undefined);
  const images = row.blocks
    .filter((b) => b.index !== undefined)
    .map((b, index) => ({ index, alt: b.text, table: "", decorative: false }));
  return {
    mode: "confirm",
    owner: "",
    expires: "",
    note: "",
    ...saved,
    images: saved?.images.length === images.length ? saved.images : images,
  };
}
export default function AccessReview({
  assessmentId,
  onClose,
}: {
  assessmentId: string;
  onClose: () => void;
}) {
  const i = useI18n(),
    t = (k: string) => i.t("imports.access." + k);
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, show] = useState<AccessView>();
  const [slot, setSlot] = useState(() => sessionStorage.getItem("review:" + assessmentId) ?? "");
  const [query, search] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [student, preview] = useState(false);
  const [previewId, stage] = useState("");
  const selected = view?.rows.find((r) => r.id === previewId);
  const [resolution, set] = useState<Resolution>();
  const [reviewer, assign] = useState("");
  const [checked, check] = useState(false);
  const row = view?.rows.find((r) => r.id === slot);
  function pick(r?: ReviewRow) {
    setSlot(r?.id ?? "");
    set(r && draft(r));
    assign(r?.decision?.reviewer ?? "");
    check(false);
    fail("");
  }
  const send = uiEvent(async (action: string, target: string = view?.target ?? "Deliver") => {
    wait(true);
    fail("");
    try {
      const result = await fetch("/api/assessments/" + assessmentId + "/access-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          target,
          slot,
          fingerprint: row?.fingerprint,
          edition: view?.edition,
          ...(action === "propose" ? { resolution, reviewer } : { checked }),
        }),
      });
      if (!result.ok) {
        fail(result.status === 409 ? "changed" : result.status === 422 ? "invalid" : "failed");
        return;
      }
      const data: AccessView = await result.json();
      show(data);
      pick(
        data.rows.find((r) => r.id === slot) ??
          data.rows.find((r) => r.status === "waiting" && r.decision?.reviewer === data.user) ??
          data.rows[0],
      );
    } catch {
      fail("failed");
    } finally {
      wait(false);
    }
  });
  const heading = useRef<HTMLHeadingElement>(null);
  function focusPlacement() {
    requestAnimationFrame(() => heading.current?.focus());
  }
  const initial = useRef(send);
  useEffect(() => {
    dialog.current?.showModal();
    initial.current("inspect");
  }, []);
  function close() {
    dialog.current?.close();
    onClose();
  }
  const status = (r: ReviewRow) => t(r.status === "open" ? "pending" : r.status);
  const label = (r: ReviewRow) =>
    [
      r.section,
      r.release === "section"
        ? ""
        : t(r.release === "follow-up" ? r.release : "placement") + " " + r.label,
      r.stage ? t("stage") + " " + r.stage : "",
    ]
      .filter(Boolean)
      .join(" · ") || t("section");
  const matches =
    view?.rows.filter((r) =>
      (
        label(r) +
        " " +
        r.blocks.map((b) => b.text).join(" ") +
        " " +
        r.findings.map((f) => t(f.code)).join(" ")
      )
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ) ?? [];
  const editing = resolution?.mode === "replace";
  const signing = row?.status === "waiting" && view?.user === row.decision?.reviewer;
  const images = editing ? resolution?.images : [];
  function update(p: Partial<Resolution>) {
    if (resolution) set({ ...resolution, ...p });
  }
  function change(index: number, p: Partial<Alternative>) {
    update({ images: resolution?.images.map((a) => (a.index === index ? { ...a, ...p } : a)) });
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={t("open")}
      class="m-auto max-h-[92dvh] w-[min(96vw,68rem)] overflow-y-auto rounded-xl bg-base-100 p-5 text-sm text-base-content shadow-xl backdrop:bg-black/40"
    >
      <header class="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-base-300 pb-3">
        <h2 class="text-xl font-semibold">{student ? t("student") : t("open")}</h2>
        <div class="flex flex-wrap gap-2">
          {row && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                stage(slot);
                preview(!student);
              }}
            >
              {t(student ? "back" : "student")}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={close}>
            {i.t("imports.faculty.close")}
          </Button>
        </div>
      </header>
      {!view && error && <p role="alert">{t(error)}</p>}
      {busy && <progress class="w-full" aria-label={t("open")} />}
      {view && (
        <div class={student ? "" : "grid gap-5 md:grid-cols-[15rem_minmax(0,1fr)]"}>
          {!student && (
            <aside class="min-w-0 space-y-3">
              <label class="block">
                {t("target")}
                <Select
                  disabled={busy}
                  value={view.target}
                  onChange={(e) => send("inspect", e.currentTarget.value)}
                >
                  {accessTargets.map((a) => (
                    <option key={a} value={a}>
                      {destinations.find((d) => d.id === a)?.label ?? a}
                    </option>
                  ))}
                </Select>
              </label>
              <label class="block">
                {t("search")}
                <Input type="search" value={query} onInput={(e) => search(e.currentTarget.value)} />
              </label>
              <p role="status">
                {view.ready
                  ? t("reviewed")
                  : view.rows.filter((r) => r.status === "approved").length +
                    " / " +
                    view.rows.length +
                    " " +
                    t("approved")}
              </p>
              <div class="max-h-48 overflow-auto md:max-h-[52dvh]">
                {matches.map((r) => (
                  <button
                    type="button"
                    key={r.id}
                    aria-current={slot === r.id ? "true" : undefined}
                    disabled={busy}
                    class={
                      "block w-full rounded-md p-2 text-start hover:bg-base-200 " +
                      (slot === r.id ? "bg-base-200 font-semibold" : "")
                    }
                    onClick={() => {
                      pick(r);
                      focusPlacement();
                    }}
                  >
                    {label(r)}
                    <span class="block text-xs font-normal">
                      <span>{status(r)}</span>{" "}
                      {Array.from(
                        new Set(
                          r.findings
                            .filter((f) => r.status !== "approved" && f.level !== "manual")
                            .map((f) => t(f.level)),
                        ),
                      ).join(" · ")}
                    </span>
                  </button>
                ))}
                {!matches.length && t("none")}
              </div>
            </aside>
          )}
          {row && resolution && (
            <section key={row.id} class="min-w-0 space-y-4">
              <h3 tabIndex={-1} ref={heading} class="text-lg font-semibold">
                {label(student && selected ? selected : row)}
              </h3>
              {student ? (
                <>
                  <Select
                    aria-label={t("placement")}
                    value={previewId}
                    onChange={(e) => stage(e.currentTarget.value)}
                  >
                    {view.rows.map((r) => (
                      <option key={r.id} value={r.id}>
                        {label(r)}
                      </option>
                    ))}
                  </Select>
                  <Preview
                    row={selected ?? row}
                    images={
                      selected && selected !== row
                        ? selected.status === "approved"
                          ? selected.decision?.resolution.images
                          : []
                        : images
                    }
                  />
                </>
              ) : (
                <>
                  {row.decision?.signed && row.status === "approved" && (
                    <p>
                      {status(row)} · {view.members[row.decision.reviewer]} ·{" "}
                      <time dateTime={row.decision.signed}>
                        {new Date(row.decision.signed).toLocaleDateString(i.locale)}
                      </time>
                    </p>
                  )}
                  {row.decision?.resolution.mode === "alternate" && <p>{t("alternateRequired")}</p>}
                  {row.related.length > 0 && (
                    <p>
                      {t("related")}{" "}
                      {view.rows
                        .filter((r) => row.related.includes(r.id))
                        .map(label)
                        .join(", ")}
                    </p>
                  )}
                  <div class={editing ? "grid gap-4 lg:grid-cols-2" : ""}>
                    <div class="min-w-0 rounded-lg border border-base-300 p-3">
                      <h4 class="mb-2 font-semibold">{t("original")}</h4>
                      <Preview row={row} />
                    </div>
                    {editing && (
                      <div class="min-w-0 rounded-lg border border-base-300 p-3">
                        <h4 class="mb-2 font-semibold">{t("alternative")}</h4>
                        <Preview row={row} images={images} />
                      </div>
                    )}
                  </div>
                  {row.feedback?.map((blocks, index) => (
                    <details key={index}>
                      <summary>
                        {t("feedback")} {index + 1}
                      </summary>
                      <Preview row={{ ...row, blocks }} />
                    </details>
                  ))}
                  <ul class="space-y-1">
                    {row.findings.map((f, n) => (
                      <li key={n} class="break-words">
                        <strong class={f.level === "error" ? "text-error" : ""}>
                          {t(f.level)}
                        </strong>{" "}
                        {t(f.code)} {f.detail}
                      </li>
                    ))}
                  </ul>
                  {row.resource && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        sessionStorage.setItem("review:" + assessmentId, slot);
                        const id = assessmentQuestionAnchor(slot);
                        close();
                        location.hash = id;
                        document.getElementById(id)?.focus();
                      }}
                    >
                      {i.t("imports.faculty.edit")}
                    </Button>
                  )}
                  <fieldset
                    disabled={signing || busy}
                    class="min-w-0 space-y-3 border-t border-base-300 pt-3"
                  >
                    <label class="block">
                      {t("decision")}
                      <Select
                        value={resolution.mode}
                        onChange={(e) =>
                          update({ mode: e.currentTarget.value as Resolution["mode"] })
                        }
                      >
                        {["confirm", "replace", "alternate", "exception"]
                          .filter((m) => m !== "replace" || resolution.images.length)
                          .map((m) => (
                            <option key={m} value={m}>
                              {t(m)}
                            </option>
                          ))}
                      </Select>
                    </label>
                    {editing &&
                      resolution.images.map(({ index, alt, table, decorative }) => (
                        <fieldset key={index} class="min-w-0 space-y-2">
                          <legend>
                            {t("alt")} {index + 1}
                          </legend>
                          <label>
                            <input
                              type="checkbox"
                              checked={decorative}
                              onChange={(e) =>
                                change(index, {
                                  decorative: e.currentTarget.checked,
                                  table: "",
                                  alt: "",
                                })
                              }
                            />{" "}
                            {t("decorative")}
                          </label>
                          {!decorative && (
                            <>
                              <Input
                                aria-label={t("alt") + " " + (index + 1)}
                                value={alt}
                                onInput={(e) => change(index, { alt: e.currentTarget.value })}
                              />
                              <label class="block">
                                {t("table")}
                                <Textarea
                                  rows={4}
                                  value={table}
                                  onInput={(e) => change(index, { table: e.currentTarget.value })}
                                />
                              </label>
                            </>
                          )}
                        </fieldset>
                      ))}
                    {(resolution.mode === "exception" || resolution.mode === "alternate") && (
                      <>
                        <label class="block">
                          {t("owner")}
                          <Input
                            value={resolution.owner}
                            onInput={(e) => update({ owner: e.currentTarget.value })}
                          />
                        </label>
                        <label class="block">
                          {t("expires")}
                          <Input
                            type="date"
                            value={resolution.expires}
                            onInput={(e) => update({ expires: e.currentTarget.value })}
                          />
                        </label>
                      </>
                    )}
                    <label class="block">
                      {t("note")}
                      <Textarea
                        value={resolution.note}
                        onInput={(e) => update({ note: e.currentTarget.value })}
                      />
                    </label>
                    <label class="block">
                      {t("reviewer")}
                      <Select value={reviewer} onChange={(e) => assign(e.currentTarget.value)}>
                        <option value="">—</option>
                        {Object.entries(view.members)
                          .filter(([id]) => signing || id !== view.user)
                          .map(([id, name]) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                      </Select>
                    </label>
                  </fieldset>
                  {signing && (
                    <label class="block">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => check(e.currentTarget.checked)}
                      />{" "}
                      {t("check")}
                    </label>
                  )}
                  {error && (
                    <p role="alert" class="text-error">
                      {t(error)}
                    </p>
                  )}
                  <Button
                    type="button"
                    disabled={busy || (signing && !checked)}
                    onClick={() => send(signing ? "approve" : "propose")}
                  >
                    {t(signing ? "approve" : "send")}
                  </Button>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </dialog>
  );
}
