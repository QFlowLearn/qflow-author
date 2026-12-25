import { eq } from "drizzle-orm";
import { db } from "../../lib/db.ts";
import {
  assessmentDeliveryPublishAttempts,
  assessmentExportReceipts,
  assessmentPlacements,
} from "../../lib/db/schema.ts";
import { getAssessment } from "../../lib/services/assessment_records.ts";
import {
  type DeliveryPublishRequest,
  type DeliveryPublishResponse,
  buildDeliveryPublishRequest,
} from "../../lib/delivery_publish.ts";
import { preserveUses } from "../../lib/services/post_exam_identity.ts";
import { buildAssessmentPackage } from "../../lib/export/assessment_package.ts";
import { createMaterializedAssessmentExport } from "../../lib/export/authorized_assessment_export_service.ts";
import { persistMaterializedAssessmentExport } from "../../lib/export/assessment_export_receipt_store.ts";
import {
  strictAssessmentExportRequirements,
  exportActorIdFromAuthenticatedUser,
} from "../../lib/export/assessment_export_requirements.ts";
import {
  claimDeliveryPublishAttempt,
  completeDeliveryPublishAttempt,
  prepareDeliveryPublishAttempt,
} from "../../lib/services/delivery_publish_attempts.ts";
import { createMemoryObjectStorage } from "../memory_object_storage.ts";
import type { RequestContext } from "../../lib/tenants.ts";
import type { Source, Snapshot } from "../../lib/post_exam.ts";
import { testAssessmentBlueprint } from "../assessment_blueprint_fixture.ts";
import { createAssessmentDraft, deleteAssessment } from "../assessment_fixture.ts";
import { addEnrichmentQuestions } from "./enrichment_workspace.ts";

type BankSample = {
  ids: string[];
  handoff?: (
    request: DeliveryPublishRequest,
    bytes: Uint8Array,
  ) => Promise<DeliveryPublishResponse>;
};
type Setup = (exam: NonNullable<Awaited<ReturnType<typeof getAssessment>>>) => Promise<void>;
export async function withPublishedExam(
  ctx: RequestContext,
  count: number,
  run: (fixture: Awaited<ReturnType<typeof publish>>) => Promise<void>,
  before?: Setup,
  maxima?: Record<number, number>,
  sample?: BankSample,
) {
  const exam = await createAssessmentDraft(ctx, {
    title: "Systems II",
    targetCount: count,
    blueprint: sample
      ? undefined
      : testAssessmentBlueprint([{ id: "systems", questionType: "single_select", count }]),
  });
  try {
    await run(await publish(ctx, exam.id, count, before, maxima, sample));
  } finally {
    await db
      .delete(assessmentDeliveryPublishAttempts)
      .where(eq(assessmentDeliveryPublishAttempts.assessmentId, exam.id));
    await db
      .delete(assessmentExportReceipts)
      .where(eq(assessmentExportReceipts.assessmentId, exam.id));
    await deleteAssessment(ctx, exam.id);
  }
}
async function publish(
  ctx: RequestContext,
  id: string,
  count: number,
  before?: Setup,
  maxima?: Record<number, number>,
  sample?: BankSample,
) {
  const partId = (await getAssessment(ctx, id))?.parts[0].id;
  if (!partId) throw Error("Missing part");
  const questions =
    sample?.ids ??
    (await addEnrichmentQuestions(ctx, count, db, { distinctContent: true, maxima }));
  const rows = questions.map((questionId, n) => ({
    id: crypto.randomUUID(),
    questionId,
    assessmentPartId: partId,
    position: n + 1,
    blueprintTargetId: sample ? null : "systems",
    pinnedRevision: 1,
  }));
  await db.insert(assessmentPlacements).values(rows);
  let exam = await getAssessment(ctx, id);
  if (!exam) throw Error("Missing exam");
  await before?.(exam);
  if (before) exam = (await getAssessment(ctx, id))!;
  const storage = createMemoryObjectStorage();
  const input = {
    assessment: exam,
    auth: ctx,
    targetId: "qti3-conformant",
    requirements: strictAssessmentExportRequirements(),
    readUploadBytes: (value: { path: string }) => storage.readObject(value.path),
  };
  const built = await buildAssessmentPackage(input);
  if (!built.ok || built.preflight._tag !== "Evaluated") throw Error("Cannot build exam");
  const exported = await createMaterializedAssessmentExport({
    ...input,
    storage,
    authorizedBy: exportActorIdFromAuthenticatedUser(ctx.userId),
    approvedPreflightId: built.preflight.preflightId,
    acknowledgementToken: built.preflight.acknowledgementToken,
    createdAt: new Date(),
  });
  if (!exported.ok || !(await persistMaterializedAssessmentExport(ctx, exported.value)).ok)
    throw Error("Cannot materialize exam");
  const { receipt } = exported.value;
  const attemptId = crypto.randomUUID(),
    publishId = "qflow-" + attemptId;
  const request = buildDeliveryPublishRequest(
    ctx,
    exam,
    "https://qflow.local/api/assessments/" + id + "/package?receiptId=" + receipt.receiptId,
    { publishId },
  );
  await prepareDeliveryPublishAttempt(ctx, {
    assessmentId: id,
    attemptId,
    exportReceiptId: receipt.receiptId,
    preflightId: receipt.preflightId,
    request,
  });
  await preserveUses(ctx, exam, receipt.receiptId);
  const claim = await claimDeliveryPublishAttempt(ctx, id, attemptId);
  if (claim._tag !== "Claimed") throw Error("Missing attempt");
  const response: DeliveryPublishResponse = sample?.handoff
    ? await sample.handoff(request, built.artifact.bytes)
    : {
        publishId,
        status: "published",
        version: {
          assessmentId: "deliver-test",
          assessmentVersionId: crypto.randomUUID(),
          sourcePackageSha256: receipt.package.sha256,
        },
      };
  if (
    response.version.sourcePackageSha256 &&
    response.version.sourcePackageSha256 !== receipt.package.sha256
  )
    throw Error("Deliver package mismatch");
  await completeDeliveryPublishAttempt(ctx, {
    assessmentId: id,
    attemptId,
    leaseToken: claim.attempt.leaseToken,
    response,
  });
  const source: Source = {
    title: "Systems II · Spring",
    assignment: crypto.randomUUID(),
    date: "2026-04-01T12:00:00Z",
    digest: receipt.package.sha256,
    minimum: 5,
    assessment: id,
    version: response.version.assessmentVersionId,
    publish: publishId,
  };
  const stat = {
    scored: 120,
    fullCredit: 42,
    pointBiserial: -0.18,
    sampleSize: 119,
    unavailable: null,
  };
  const snapshot: Snapshot = {
    id: 101,
    finished: "2026-04-02T12:00:00Z",
    attempts: 120,
    items: rows.map((r, index) => {
      const n = index + 1;
      const decision =
        n === 12
          ? "retain"
          : n === 38 || count === 1
            ? "revise"
            : n === 72
              ? "reteach"
              : n === 90
                ? "retire"
                : null;
      return {
        itemId: "enrichment-" + index,
        href: "items/item-" + r.questionId + "-r1.xml",
        decision,
        event: decision ? n : null,
        correction: n === 38 ? "accept-additional-response" : null,
        statistics: {
          original: stat,
          current: { ...stat, fullCredit: n === 38 ? 96 : 42, pointBiserial: 0 },
        },
      };
    }),
  };
  return { source, snapshot, exam, storage, rows, receipt, built, input };
}
