import { isCanonicalUuid } from "../uuid.ts";
import { and, eq } from "drizzle-orm";
import type { DbReadConnection } from "../db.ts";
import { accessReviews } from "../db/schema.ts";
import type { RequestContext } from "../tenants.ts";
import {
  assess,
  type AccessBook,
  type AccessTarget,
  type AccessSlot,
  type ReviewRow,
} from "../access_review.ts";
import { digest, replaceImages } from "../access_content.ts";
import type { AssessmentExportDocument } from "../export/assessment.ts";

export async function accessBook(db: DbReadConnection, ctx: RequestContext, id: string) {
  if (!isCanonicalUuid(id)) return undefined;
  const [row] = await db
    .select()
    .from(accessReviews)
    .where(and(eq(accessReviews.assessmentId, id), eq(accessReviews.tenantId, ctx.tenantId)));
  return row?.document;
}
export async function currentReview(
  slots: AccessSlot[],
  target: AccessTarget,
  book: AccessBook,
  members: Record<string, string>,
) {
  const day = new Date().toISOString().slice(0, 10);
  const rows = slots.map((slot) => {
    const row = assess(slot, target, book, day);
    if (row.decision && !members[row.decision.reviewer]) row.status = "stale";
    row.related = slots
      .filter(
        (other) =>
          (other.source === slot.source ||
            other.exhibits?.some((x) => slot.exhibits?.includes(x))) &&
          slot.id !== other.id,
      )
      .map((other) => other.id);
    if (target !== "Deliver" && !row.decision) {
      const native = assess(slot, "Deliver", book, day);
      if (native.status === "approved" && native.decision?.resolution.images.length)
        row.candidate = native.decision.resolution.images;
    }
    return row;
  });
  const ready =
    rows.length > 0 &&
    rows.every((row) => row.status === "approved" && row.decision?.resolution.mode !== "alternate");
  const edition = await digest({
    target,
    placements: rows.map((r) => [r.id, r.fingerprint, r.decision?.id ?? null, r.status]),
  });
  return { rows, ready, edition };
}

export function applyAccess(
  document: AssessmentExportDocument,
  items: Record<string, string>,
  rows: ReviewRow[],
) {
  const originals = { ...items };

  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const part of document.parts) {
    const intro = byId.get("section:" + part.id);
    if (
      intro?.status === "approved" &&
      part.options?.instructionsHtml &&
      intro.decision?.resolution.images.length
    ) {
      const wrapped = replaceImages(
        "<section>" + part.options.instructionsHtml + "</section>",
        intro.decision.resolution.images,
      );
      Object.assign(part, {
        options: { ...part.options, instructionsHtml: wrapped.slice(9, -10) },
      });
    }
    for (const p of part.placements) {
      const row = byId.get(p.id);
      const images = row?.status === "approved" ? row.decision?.resolution.images : undefined;
      if ("content" in p) {
        if (p.content.kind === "image" && images?.length) {
          const image = images[0];
          Object.assign(p.content, {
            alt: image.alt,
            longDescription: image.table || p.content.longDescription,
          });
        }
        continue;
      }
      const key = p.itemId;
      const xml = images?.length ? replaceImages(originals[key], images) : originals[key];
      items[key] = xml;
    }
  }
}
