import { assessmentSelectionRevisions } from "./bank_question_identity.ts";
import { parseValidPersistedDraft } from "../persisted_draft.ts";
import type { Rule } from "../passing_standard.ts";
import { faculty } from "./exam_review.ts";
import { and, eq, desc } from "drizzle-orm";
import {
  assessmentDeliveryPublishAttempts as attempts,
  assessmentExportReceipts as receipts,
  passingStandards,
} from "../db/schema.ts";
import type { DbReadConnection } from "../db.ts";
import { publishedCanonicalRevision } from "../assessment_publication_status.ts";
import { isSafeHttpsUrl } from "../http_url.ts";
import type { RequestContext } from "../tenants.ts";
import { type Check, plans } from "../follow_up.ts";
import { getAssessment } from "./assessment_records.ts";
import { examCanonical } from "./post_exam_identity.ts";
import { parseDeliveryPublishAttemptRow } from "./delivery_publish_attempt_state.ts";

// A terminal assessment cannot assign another plan. Published form and approved edition must still match.
export async function availableChecks(db: DbReadConnection, ctx: RequestContext, source: string) {
  const rows = await db
    .select({ attempt: attempts, receipt: receipts.receipt, book: passingStandards.document })
    .from(attempts)
    .innerJoin(
      receipts,
      and(
        eq(receipts.id, attempts.exportReceiptId),
        eq(receipts.tenantId, ctx.tenantId),
        eq(receipts.assessmentId, attempts.assessmentId),
      ),
    )
    .innerJoin(
      passingStandards,
      and(
        eq(passingStandards.assessmentId, attempts.assessmentId),
        eq(passingStandards.tenantId, ctx.tenantId),
      ),
    )
    .where(and(eq(attempts.tenantId, ctx.tenantId), eq(attempts.phase, "published")))
    .orderBy(desc(attempts.publishedAt));
  const list: Check[] = [];
  const members = rows.length ? await faculty(db, ctx) : {};
  const seen = new Set<string>();
  for (const { attempt, receipt, book } of rows) {
    const id = attempt.assessmentId;
    if (id === source || seen.has(id)) continue;
    seen.add(id);
    const e = book.history.find((x) => x.edition === book.active);
    if (!e || !members[e.approver] || plans(e.rules).length) continue;
    const published = parseDeliveryPublishAttemptRow(attempt);
    if (published.phase !== "published") continue;
    const doc = JSON.parse(receipt);
    const exam = await getAssessment(ctx, id, db);
    if (
      !exam ||
      !doc?.package?.sha256 ||
      exam.adaptivePlan ||
      !published.response.version.sourcePackageSha256 ||
      published.response.version.sourcePackageSha256 !== doc.package.sha256 ||
      publishedCanonicalRevision(doc, id, attempt.exportReceiptId) !==
        (await examCanonical(db, ctx, exam))
    )
      continue;
    const url = published.response.links?.previewUrl;
    list.push({
      exam: id,
      title: exam.title,
      edition: e.edition,
      form: e.form,
      version: published.response.version.assessmentVersionId,
      ...(url && isSafeHttpsUrl(url) ? { preview: url } : {}),
    });
  }
  return list;
}

// Check the authored text server-side. Never send the other form's question bank to the editor.
export async function safeCopy(
  db: DbReadConnection,
  ctx: RequestContext,
  id: string,
  rules: Rule[],
  checks: Check[],
) {
  const tasks = plans(rules);
  if (!tasks.length) return true;
  const normalize = (s: string) =>
    s
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const copy = tasks
    .flatMap(({ activity: a }) => [
      a.action,
      a.contact,
      a.title,
      a.why,
      a.resource,
      a.verifier,
      a.retry,
    ])
    .map(normalize);
  const sources = [
    id,
    ...checks.filter((c) => tasks.some((t) => t.activity.check === c.version)).map((c) => c.exam),
  ];
  for (const exam of sources) {
    const rows = await assessmentSelectionRevisions(db, ctx.tenantId, exam);
    if (!rows?.length) return false;
    for (const row of rows) {
      const draft = parseValidPersistedDraft(row.body);
      const protectedText = [draft.title, "promptHtml" in draft ? draft.promptHtml : undefined];
      if (draft.type === "single_select" || draft.type === "multi_select")
        for (const choice of draft.choices ?? []) protectedText.push(choice.html, choice.text);
      for (const value of protectedText)
        if (value) {
          const text = normalize(value);
          if (text && copy.some((s) => s === text || (text.length >= 10 && s.includes(text))))
            return false;
        }
    }
  }
  return true;
}
