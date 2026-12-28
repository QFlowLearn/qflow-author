import { unzipSync, zipSync, strToU8 } from "fflate";
import { exportQti3TestItemXml } from "../qti3_writer_test_helpers.ts";
import { eq } from "drizzle-orm";
import { db } from "../../lib/db.ts";
import { workflowDispatches } from "../../lib/db/schema.ts";
import {
  assignMigrationBatchReviewer,
  getMigrationBatch,
} from "../../lib/import/migration_batches.ts";
import {
  decideMigrationRunApproval,
  submitMigrationRunForApproval,
} from "../../lib/import/migration_approvals.ts";
import { enqueueMigrationBatch } from "../../lib/import/migration_enqueue.ts";
import { pilotAction } from "../../lib/import/pilot_actions.ts";
import { pilotWorkspace } from "../../lib/import/pilot_inventory.ts";
import { runSourceMigrationWorkflow } from "../../lib/workflows/job_workflows.ts";
import type { RequestContext } from "../../lib/tenants.ts";
import { createMemoryObjectStorage } from "../memory_object_storage.ts";
import { qtiOrganizationPackage } from "./qti_organization_package.ts";
export function form(action: string, values: Record<string, string> = {}) {
  const data = new FormData();
  data.set("action", "pilot-" + action);
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
export async function start(ctx: RequestContext, id: string, course = "BIO 102") {
  await pilotAction(
    ctx,
    id,
    form("start", {
      course,
      steward: ctx.userId,
      categories: "Cells → Biology",
      framework: "2024 → 2026",
    }),
  );
}
export async function report(ctx: RequestContext, id: string) {
  const batch = await getMigrationBatch(ctx, id);
  if (!batch) throw Error("Missing batch");
  const view = await pilotWorkspace(ctx, batch);
  if (view?.stage !== "review") throw Error("Missing pilot");
  return view;
}
export async function approve(ctx: RequestContext, batch: string, run: string) {
  await assignMigrationBatchReviewer(ctx, batch, ctx.userId);
  await submitMigrationRunForApproval(ctx, run);
  await decideMigrationRunApproval(ctx, run, { decision: "approve" });
}
export async function scienceFiles() {
  const files = unzipSync(await qtiOrganizationPackage());
  files["items/energy.xml"] = strToU8(
    exportQti3TestItemXml(
      "multi_select",
      {
        title: "Conservation",
        bodyHtml: "<p>Which quantities are conserved in an isolated system?</p>",
        promptHtml: "Choose all that apply.",
        responseMode: "partial",
        maximumScore: 2,
        choices: [
          { id: "A", text: "Energy" },
          { id: "B", text: "Momentum" },
          { id: "C", text: "Temperature" },
        ],
        correctIds: ["A", "B"],
        answerFeedback: {
          correct: { text: "Reserved explanation", link: null, media: null },
          incorrect: null,
        },
      },
      { identifier: "energy", scoring: "map_response" },
    ),
  );
  return files;
}
export async function ingest(
  ctx: RequestContext,
  storage: ReturnType<typeof createMemoryObjectStorage>,
  files: Record<string, Uint8Array>,
  filename: string,
) {
  const bytes = zipSync(files);
  const batch = await enqueueMigrationBatch(
    ctx,
    {
      purpose: "recover_existing",
      destination: { _tag: "WorkspaceBank", collectionId: null },
      idempotencyKey: crypto.randomUUID(),
      sources: [
        {
          source: { filename, bytes, mime: "application/zip" },
          adapter: { id: "qti3", version: "1" },
        },
      ],
    },
    { storage },
  );
  const run = batch.runs[0].id;
  const [dispatch] = await db
    .select()
    .from(workflowDispatches)
    .where(eq(workflowDispatches.jobId, run));
  await runSourceMigrationWorkflow(
    { jobId: run, workflowExecutionId: dispatch.id },
    { do: (_name, _config, operation) => operation(), sleep: () => Promise.resolve() },
    { database: db, storage },
  );
  return batch;
}
