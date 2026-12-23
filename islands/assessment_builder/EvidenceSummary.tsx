import { useState, useEffect } from "preact/hooks";
import { followUpHref, type Workspace } from "../../lib/post_exam.ts";
import { useI18n } from "../../lib/i18n/context.tsx";
import Button from "../../components/ui/Button.tsx";

export function EvidenceSummary({
  item,
  revision,
  lazy = false,
}: {
  item: string;
  revision: number;
  lazy?: boolean;
}) {
  const i = useI18n();
  const [opened, set] = useState(!lazy);
  const [view, show] = useState<Workspace | null>();
  const t = (k: string) => i.t("imports.follow." + k);
  useEffect(() => {
    if (!opened) return;
    const request = new AbortController();
    show(undefined);
    fetch("/api/items/follow-up?item=" + item, {
      method: "POST",
      body: JSON.stringify({ action: "inspect" }),
      headers: { "content-type": "application/json" },
      signal: request.signal,
    })
      .then(async (r) => {
        const data: Workspace | null = r.ok ? await r.json() : null;
        if (!request.signal.aborted) show(data);
      })
      .catch(() => {
        if (!request.signal.aborted) show(null);
      });
    return () => request.abort();
  }, [item, revision, opened]);
  if (!opened)
    return (
      <Button type="button" variant="text" onClick={() => set(true)}>
        {t("show")}
      </Button>
    );
  const exact = view?.books
    .flatMap((b) => {
      const last = b.history.at(-1);
      const row = last?.items.find((r) =>
        r.uses.some((u) => u.question === item && u.revision === revision),
      );
      return row && last
        ? [{ row, title: b.source.title, date: last.finished, reopened: b.reopened }]
        : [];
    })
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const stat = exact?.row.statistics?.current;
  const summary = exact
    ? [
        exact.title,
        i.formatDateNamed(new Date(exact.date)),
        stat
          ? stat.fullCredit +
            "/" +
            stat.scored +
            " · r = " +
            (stat.pointBiserial ?? "—") +
            " (n=" +
            stat.sampleSize +
            ")"
          : t("private"),
        exact.row.decision && t(exact.row.decision),
        exact.reopened && i.t("imports.faculty.pending"),
      ]
        .filter(Boolean)
        .join(" · ")
    : t(
        view === undefined
          ? "show"
          : !view || view.offline
            ? "offline"
            : view.restricted
              ? "private"
              : view.used
                ? "earlier"
                : "none",
      );
  return (
    <a
      class="underline"
      href={followUpHref(undefined, item, revision)}
      target="_blank"
      rel="noopener"
    >
      {summary}
    </a>
  );
}
