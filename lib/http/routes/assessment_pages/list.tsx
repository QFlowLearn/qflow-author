import { reviewHref } from "../../../exam_review.ts";
import { mountIsland } from "../../../rendering/mount_island.ts";
import LocalizedTimestampView from "../../../../islands/LocalizedTimestamp.tsx";
import Button from "../../../../components/ui/Button.tsx";
import Input from "../../../../components/ui/Input.tsx";
import AssessmentActionsMenuView from "../../../../islands/AssessmentActionsMenu.tsx";
import NewAssessmentButton from "../../../../components/NewAssessmentButton.tsx";
import { type DeliverySummary, readDeliverySummary } from "../../../delivery_metadata.ts";
import {
  type DeliveryPublishCapability,
  getDeliveryPublishCapability,
} from "../../../delivery_publish.ts";
import { listAssessments } from "../../../services/assessment_records.ts";
import { defineHttpRoute, type HttpHandler } from "../../route.ts";
import { requireAuthContext } from "../../../tenants.ts";
import type { I18n } from "../../../i18n/messages.ts";
import type { MessageCatalog } from "../../../i18n/messages.ts";
import { createI18nPayload } from "../../../i18n/payload.ts";

type Row = {
  id: string;
  title: string;
  updatedAt?: string;
  createdAt?: string;
  partsCount: number;
  itemsCount: number;
  brief?: string;
  delivery?: DeliverySummary | null;
};

type Data = {
  rows: Row[];
  q: string;
  tags: string;
  sort: string;
  deliveryCapability?: DeliveryPublishCapability;
  i18n: I18n;
  catalog: MessageCatalog;
};
type SortKey = "updated" | "created" | "title" | "items" | "parts";

const sortKeys = new Set<SortKey>(["updated", "created", "title", "items", "parts"]);

const methods = {
  async GET(ctx) {
    const u = ctx.url;
    const q = (u.searchParams.get("q") || "").trim();
    const tagsStr = (u.searchParams.get("tags") || "").trim();
    const requestedSort = (u.searchParams.get("sort") || "updated").trim();
    const sort = sortKeys.has(requestedSort as SortKey) ? (requestedSort as SortKey) : "updated";
    const auth = requireAuthContext(ctx.state);
    const summaries = await listAssessments(auth, 200);
    const rows: Row[] = summaries.map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt ?? undefined,
      createdAt: s.createdAt ?? undefined,
      partsCount: s.partsCount ?? 0,
      itemsCount: s.itemsCount ?? 0,
      brief: s.brief,
      delivery: readDeliverySummary(s.metadata),
    }));
    const tagList = tagsStr
      ? tagsStr
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const query = q.toLowerCase();
    const filtered = rows.filter((r) => {
      const hay = `${r.title} ${r.brief || ""}`.toLowerCase();
      const qok = !query || hay.includes(query);
      const tok =
        tagList.length === 0 ||
        (r.brief || "")
          .toLowerCase()
          .split(/\W+/)
          .some((w) => tagList.includes(w));
      return qok && tok;
    });
    if (sort === "updated") {
      filtered.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    } else if (sort === "created") {
      filtered.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    } else if (sort === "title") {
      filtered.sort((a, b) => ctx.state.i18n.collator.compare(a.title, b.title));
    } else if (sort === "items") {
      filtered.sort((a, b) => b.itemsCount - a.itemsCount);
    } else if (sort === "parts") {
      filtered.sort((a, b) => b.partsCount - a.partsCount);
    }
    const deliveryCapability = await getDeliveryPublishCapability(auth.tenantId);
    return ctx.render(
      <AssessmentsIndex
        rows={filtered}
        q={q}
        tags={tagsStr}
        sort={sort}
        deliveryCapability={deliveryCapability}
        i18n={ctx.state.i18n}
        catalog={ctx.state.catalog}
      />,
    );
  },
} satisfies Readonly<Record<string, HttpHandler>>;
export const assessmentListPageRoute = defineHttpRoute("/assessments", {
  ...methods,
  HEAD: methods.GET,
});

export default function AssessmentsIndex({
  rows,
  q,
  tags,
  sort,
  deliveryCapability,
  i18n,
  catalog,
}: Data) {
  const deliveryPublishAvailable = deliveryCapability?.enabled === true;
  const activeFilters = [q.trim(), tags.trim()].filter(Boolean).length;
  const showGettingStarted = rows.length === 0 && activeFilters === 0;
  const rowCountLabel = i18n.t("list.count", { count: rows.length });
  return (
    <section class="space-y-4">
      <div class="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <h1 class="text-2xl font-semibold">{i18n.t("list.title")}</h1>
        <div class="flex flex-wrap gap-3">
          {showGettingStarted && (
            <Button href="/demo/presidents" variant="default">
              {i18n.t("list.exploreSample")}
            </Button>
          )}
          <Button href="/assessments/new" variant="default">
            {i18n.t("list.bringFiles")}
          </Button>
          <NewAssessmentButton variant="primary" buttonClass="gap-2">
            {i18n.t("list.newBlank")}
          </NewAssessmentButton>
        </div>
      </div>

      {!showGettingStarted && (
        <form method="get" class="grid grid-cols-2 items-end gap-3 lg:grid-cols-[2fr_1fr_1fr_auto]">
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-sm font-medium">{i18n.t("list.filters.titleLabel")}</span>
            <Input name="q" value={q} placeholder={i18n.t("list.filters.titlePlaceholder")} />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-sm font-medium">{i18n.t("list.filters.keywordsLabel")}</span>
            <Input
              name="tags"
              value={tags}
              placeholder={i18n.t("list.filters.keywordsPlaceholder")}
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {i18n.t("list.filters.sort")}
            <select name="sort" class="ds-select w-full bg-base-100">
              {Array.from(sortKeys).map((key) => (
                <option key={key} value={key} selected={sort === key}>
                  {i18n.t("list.sort." + key)}
                </option>
              ))}
            </select>
          </label>
          <div class="flex flex-wrap gap-2">
            <Button type="submit">{i18n.t("list.filters.apply")}</Button>
            {activeFilters > 0 && (
              <Button href={buildAssessmentsHref({ sort })} variant="ghost">
                {i18n.t("list.filters.clear")}
              </Button>
            )}
          </div>
        </form>
      )}
      {rows.length > 0 && (
        <p class="text-sm text-base-content/80" role="status">
          {rowCountLabel}
        </p>
      )}
      {rows.length === 0 ? (
        <div class="rounded-lg border border-base-300/70 bg-base-100 p-6 text-sm text-base-content/70">
          <div class="max-w-xl space-y-3">
            <div class="text-base font-medium text-base-content">{i18n.t("list.empty.title")}</div>
            <p>
              {activeFilters > 0
                ? i18n.t("list.empty.filteredBody")
                : i18n.t("list.empty.unfilteredBody")}
            </p>
            {showGettingStarted && (
              <a href="/help/qti-fidelity" class="inline-block py-2 text-secondary underline">
                {i18n.t("list.importGuide.link")}
              </a>
            )}
            {activeFilters > 0 && (
              <div class="flex flex-wrap gap-2">
                <Button href={buildAssessmentsHref({ sort })}>
                  {i18n.t("list.filters.clear")}
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div class="overflow-hidden rounded-lg border border-base-300/70 bg-base-100 shadow-none">
          <div class="overflow-x-auto">
            <table class="w-full table-fixed text-sm">
              <thead class="border-b border-base-300/70 bg-base-200/80 text-left text-xs font-medium uppercase tracking-normal text-base-content/70">
                <tr>
                  <SortableHeading
                    href={buildAssessmentsHref({ q, tags, sort: "title" })}
                    active={sort === "title"}
                    direction="ascending"
                    label={i18n.t("list.table.headers.assessment")}
                    className="w-full px-4 py-3"
                    ariaLabel={i18n.t("list.table.sortBy", {
                      column: i18n.t("list.table.headers.assessment"),
                    })}
                  />
                  <SortableHeading
                    href={buildAssessmentsHref({ q, tags, sort: "items" })}
                    active={sort === "items"}
                    direction="descending"
                    label={i18n.t("list.table.headers.items")}
                    className="hidden w-24 px-3 py-3 text-right sm:table-cell"
                    ariaLabel={i18n.t("list.table.sortBy", {
                      column: i18n.t("list.table.headers.items"),
                    })}
                  />
                  <SortableHeading
                    href={buildAssessmentsHref({ q, tags, sort: "parts" })}
                    active={sort === "parts"}
                    direction="descending"
                    label={i18n.t("list.table.headers.parts")}
                    className="hidden w-24 px-3 py-3 text-right md:table-cell"
                    ariaLabel={i18n.t("list.table.sortBy", {
                      column: i18n.t("list.table.headers.parts"),
                    })}
                  />
                  <SortableHeading
                    href={buildAssessmentsHref({ q, tags, sort: "updated" })}
                    active={sort === "updated"}
                    direction="descending"
                    label={i18n.t("list.table.headers.updated")}
                    className="hidden w-36 px-3 py-3 lg:table-cell"
                    ariaLabel={i18n.t("list.table.sortBy", {
                      column: i18n.t("list.table.headers.updated"),
                    })}
                  />
                  <SortableHeading
                    href={buildAssessmentsHref({ q, tags, sort: "created" })}
                    active={sort === "created"}
                    direction="descending"
                    label={i18n.t("list.table.headers.created")}
                    className="hidden w-36 px-3 py-3 xl:table-cell"
                    ariaLabel={i18n.t("list.table.sortBy", {
                      column: i18n.t("list.table.headers.created"),
                    })}
                  />
                  <th class="w-32 px-4 py-3 text-right">{i18n.t("list.table.headers.actions")}</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-base-300/60">
                {rows.map((r) => (
                  <tr key={r.id} class="group hover:bg-base-200/60">
                    <td class="min-w-0 px-4 py-4 align-top">
                      <div class="min-w-0 space-y-1.5">
                        <a
                          href={`/assessments/${r.id}`}
                          id={"title-" + r.id}
                          class="block wrap-anywhere text-base font-medium text-base-content underline-offset-4 group-hover:underline"
                        >
                          {r.title}
                        </a>
                        <div class="text-xs text-base-content/60 sm:hidden">
                          {i18n.t("list.table.mobile.items", { count: r.itemsCount })} ·{" "}
                          {i18n.t("list.table.mobile.parts", { count: r.partsCount })}
                          {" · "}
                          {i18n.rich("list.table.mobile.updated", {
                            date: formatTableDate(r.updatedAt, i18n),
                          })}
                        </div>
                        {r.brief && (
                          <div class="line-clamp-2 text-sm text-base-content/65">{r.brief}</div>
                        )}
                        {!r.delivery && (
                          <span class="text-xs text-base-content/80">
                            {i18n.t("list.readiness.draft")}
                          </span>
                        )}
                        {r.delivery && (
                          <div class="flex flex-wrap items-center gap-2 text-xs text-base-content/65">
                            <span class="inline-flex items-center rounded-sm border border-success/30 bg-success/10 px-2 py-0.5 font-medium text-success">
                              {i18n.t("list.table.published")}
                            </span>
                            <span>{formatTableDate(r.delivery.publishedAt, i18n)}</span>
                            <details>
                              <summary class="cursor-pointer">ID</summary>
                              <code class="wrap-anywhere">{r.delivery.assessmentVersionId}</code>
                            </details>
                          </div>
                        )}
                        <a
                          href={reviewHref(r.id)}
                          id={"review-" + r.id}
                          aria-labelledby={"review-" + r.id + " title-" + r.id}
                          class="inline-block py-1 text-sm text-secondary underline underline-offset-4"
                        >
                          {i18n.t("imports.faculty.open")}
                        </a>
                      </div>
                    </td>
                    <td class="hidden px-3 py-4 text-right align-top text-base-content/70 sm:table-cell">
                      {i18n.formatNumber(r.itemsCount)}
                    </td>
                    <td class="hidden px-3 py-4 text-right align-top text-base-content/70 md:table-cell">
                      {i18n.formatNumber(r.partsCount)}
                    </td>
                    <td class="hidden px-3 py-4 align-top text-base-content/70 lg:table-cell">
                      {formatTableDate(r.updatedAt, i18n)}
                    </td>
                    <td class="hidden px-3 py-4 align-top text-base-content/70 xl:table-cell">
                      {formatTableDate(r.createdAt, i18n)}
                    </td>
                    <td class="px-4 py-4 align-top">
                      <div class="flex items-center justify-end gap-2">
                        <Button size="sm" variant="primary" href={`/assessments/${r.id}`}>
                          {i18n.t("list.table.edit")}
                        </Button>
                        <AssessmentActionsMenu
                          assessmentId={r.id}
                          assessmentTitle={r.title}
                          deliveryPreviewUrl={r.delivery?.previewUrl}
                          deliveryAdminUrl={r.delivery?.adminUrl}
                          deliveryPublishAvailable={deliveryPublishAvailable}
                          payload={createI18nPayload(i18n.locale, catalog, ["assessments"])}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function buildAssessmentsHref({ q, tags, sort }: { q?: string; tags?: string; sort?: string }) {
  const params = new URLSearchParams();
  if (q?.trim()) params.set("q", q.trim());
  if (tags?.trim()) params.set("tags", tags.trim());
  if (sort && sort !== "updated") params.set("sort", sort);
  const query = params.toString();
  return query ? `/assessments?${query}` : "/assessments";
}

function formatTableDate(value: string | undefined, i18n: I18n) {
  if (!value) return i18n.t("list.table.unavailable");
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? (
    i18n.t("list.table.unavailable")
  ) : (
    <LocalizedTimestamp
      value={date.toISOString()}
      locale={i18n.locale}
      showTime={false}
      dateStyle="numeric"
    />
  );
}

function SortableHeading({
  href,
  active,
  direction,
  label,
  className,
  ariaLabel,
}: {
  href: string;
  active: boolean;
  direction: "ascending" | "descending";
  label: string;
  className: string;
  ariaLabel: string;
}) {
  return (
    <th class={className} aria-sort={active ? direction : "none"}>
      <a
        href={href}
        class={`inline-flex items-center gap-2 border-b border-transparent hover:text-base-content ${
          active ? "border-base-content text-base-content" : ""
        }`}
        aria-label={ariaLabel}
      >
        <span>{label}</span>
      </a>
    </th>
  );
}

const LocalizedTimestamp = mountIsland({
  component: "LocalizedTimestamp",
  View: LocalizedTimestampView,
});
const AssessmentActionsMenu = mountIsland({
  component: "AssessmentActionsMenu",
  View: AssessmentActionsMenuView,
});
