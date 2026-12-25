import { renderPage } from "./helpers/render_page.tsx";
import { saveQuestionRevisionFixture } from "./question_revision_fixture.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { withBankReviewSource } from "./helpers/bank_review_import.ts";
import { moodleChoices } from "./helpers/lms_import.ts";
import { saveAssessmentArrangementFixture } from "./helpers/assessment_arrangement.ts";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { exercisePilot, publishPilot } from "./helpers/pilot_delivery.ts";
import { importBatchPageRoute, manifestResponse } from "../lib/http/routes/import_pages/batch.tsx";
import { makeHttpRequest } from "./helpers/http_route.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { expect, test, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { auditLogs, migrationBatches, questions, workflowDispatches } from "../lib/db/schema.ts";
import { editorialEvents } from "../lib/db/bank_schema.ts";
import {
  assignMigrationBatchReviewer,
  getMigrationBatch,
} from "../lib/import/migration_batches.ts";
import {
  decideMigrationRunApproval,
  submitMigrationRunForApproval,
} from "../lib/import/migration_approvals.ts";
import { enqueueMigrationBatch } from "../lib/import/migration_enqueue.ts";
import { enqueueMigrationCommit } from "../lib/import/migration_commit_job.ts";
import { commitMigrationRun } from "../lib/import/migration_run_commit.ts";
import { getMigrationRun } from "../lib/import/migration_run_queries.ts";
import { updateMigrationItems } from "../lib/import/migration_run_review.ts";
import { pilotAction } from "../lib/import/pilot_actions.ts";
import { pilotWorkspace } from "../lib/import/pilot_inventory.ts";
import { reconcile, type PilotItem } from "../lib/import/pilot_reconciliation.ts";
import { runSourceMigrationWorkflow } from "../lib/workflows/job_workflows.ts";
import type { RequestContext } from "../lib/tenants.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { withBankReviewImport } from "./helpers/bank_review_import.ts";
import { createMemoryObjectStorage } from "./memory_object_storage.ts";
import { qtiOrganizationPackage } from "./helpers/qti_organization_package.ts";
afterAll(async () => await shutdownDb());

function form(action: string, values: Record<string, string> = {}) {
  const data = new FormData();
  data.set("action", "pilot-" + action);
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
async function start(ctx: RequestContext, id: string, course = "BIO 102") {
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
async function report(ctx: RequestContext, id: string) {
  const batch = await getMigrationBatch(ctx, id);
  if (!batch) throw Error("Missing batch");
  const view = await pilotWorkspace(ctx, batch);
  if (view?.stage !== "review") throw Error("Missing pilot");
  return view;
}
async function approve(ctx: RequestContext, batch: string, run: string) {
  await assignMigrationBatchReviewer(ctx, batch, ctx.userId);
  await submitMigrationRunForApproval(ctx, run);
  await decideMigrationRunApproval(ctx, run, { decision: "approve" });
}
test("missing keys on later pages remain outstanding, with no writes after withdrawal", async () => {
  await withBankReviewImport(async (ctx, run) => {
    const analysis = await getMigrationRun(ctx, run);
    if (!analysis) throw Error("Missing review");
    const id = analysis.batchId;
    await start(ctx, id);
    const view = await report(ctx, id);
    expect(view.records).toHaveLength(121);
    expect(view.records[120].warnings.length).toBeGreaterThan(0);
    expect(view.exceptions.some((e) => e.count === 61)).toBe(true);
    await withEnrichmentWorkspace(async (other) => {
      expect(await getMigrationBatch(other, id)).toBeNull();
      await expect(pilotAction(other, id, form("withdraw"))).rejects.toThrow();
    });
    const screen = await importBatchPageRoute.handle(
      makeHttpRequest(new Request("http://local/imports/batches/" + id + "?ledger=7"), {
        auth: ctx,
        params: { id },
        render: (node) => new Response(renderPage(node)),
      }),
    );
    const html = await screen.text();
    expect(html).toContain("BIO 102");
    expect(html).toContain("?page=3#item-" + view.records[120].id);
    expect(html).not.toContain("#item-" + view.records[0].id);
    const download = await importBatchPageRoute.handle(
      makeHttpRequest(new Request("http://local/imports/batches/" + id + "?manifest=1&ledger=2"), {
        auth: ctx,
        params: { id },
      }),
    );
    expect(download.status).toBe(200);
    const manifest = await download.json();
    expect(manifest.records[120]).toMatchObject({ id: view.records[120].id });
    expect(manifest.records[0]).not.toHaveProperty("importedDraft");
    const last = view.records[120];
    await pilotAction(
      ctx,
      id,
      form("decide", { item: last.id, choice: "defer", reason: "Request original key" }),
    );
    expect((await report(ctx, id)).records[120]).toMatchObject({
      choice: "defer",
      outstanding: true,
      decision: "rejected",
    });
    await pilotAction(ctx, id, form("withdraw"));
    await expect(enqueueMigrationCommit(ctx, run, [view.records[0].id], true)).rejects.toThrow(
      /closed/,
    );
    expect(
      await db.select().from(questions).where(eq(questions.tenantId, ctx.tenantId)),
    ).toHaveLength(0);
  });
});

test("real QTI pilot creates pinned revisions, blocks silent repeats and isolates course mappings", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const storage = createMemoryObjectStorage();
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
    async function analyze(course: string, template?: string) {
      const bytes = zipSync(files);
      const batch = await enqueueMigrationBatch(
        ctx,
        {
          purpose: "recover_existing",
          destination: { _tag: "WorkspaceBank", collectionId: null },
          idempotencyKey: crypto.randomUUID(),
          sources: [
            {
              source: { filename: "science.zip", bytes, mime: "application/zip" },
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
      if (template) {
        const screen = await importBatchPageRoute.handle(
          makeHttpRequest(
            new Request("http://local/imports/batches/" + batch.id + "?template=" + template),
            {
              auth: ctx,
              params: { id: batch.id },
              render: (node) => new Response(renderPage(node)),
            },
          ),
        );
        const page = await screen.text();
        expect(page).toContain('value="BIO"');
        expect(page).toContain('value="Cells → Biology"');
        expect(page).toContain('value="2024 → 2026"');
      }
      await start(ctx, batch.id, course);
      return await report(ctx, batch.id);
    }
    try {
      const first = await analyze("BIO");
      expect(first.records).toHaveLength(2);
      const run = first.records[0].run;
      const ids = first.records.map((r) => r.id);
      await updateMigrationItems(
        ctx,
        run,
        ids,
        { kind: "accept" },
        Object.fromEntries(
          first.records.map((r) => [
            r.id,
            { contentHash: r.hash, contextHash: r.context, decision: r.decision },
          ]),
        ),
      );
      await approve(ctx, first.batch, run);
      const result = await commitMigrationRun(ctx, run, {
        storage,
        approvedItemIds: ids,
        approval: true,
      });
      const committed = await report(ctx, first.batch);
      expect(committed.totals.created).toBe(2);
      expect(committed.records.map((r) => r.question)).toEqual(
        result.itemResults.map((r) => r.questionId),
      );
      expect(committed.records[0].revision).toBeTruthy();
      await expect(pilotAction(ctx, first.batch, form("withdraw"))).rejects.toThrow();
      await withPublishedExam(
        ctx,
        2,
        async ({ receipt, built, source }) => {
          const items = Object.entries(unzipSync(built.artifact.bytes)).filter(([name]) =>
            name.startsWith("items/"),
          );
          expect(items).toHaveLength(2);
          for (const [, xml] of items) expect(strFromU8(xml)).toContain('identifier="MAXSCORE"');
          expect(committed.records[1].scoring).toBe("partial");
          if (process.env["QFLOW_HARBOR_TEST_PILOT"] === "1") await exercisePilot(source.version);
          const published = await report(ctx, first.batch);
          expect(published.samples).toMatchObject([
            { receipt: receipt.receiptId, version: source.version },
          ]);
          const data = form("sign", {
            receipt: receipt.receiptId,
            reference: "practice attempts 14 and 15",
            maximum: "3",
            displayed: "3",
            correct: "1",
            incorrect: "0",
            media: "on",
            exhibits: "on",
            practice: "on",
          });
          await expect(pilotAction(ctx, first.batch, data)).rejects.toThrow(/checks/);
          data.set("privacy", "on");
          await expect(pilotAction(ctx, first.batch, data)).rejects.toThrow(/scores/);
          data.set("correct", "3");
          data.set("displayed", "2");
          await expect(pilotAction(ctx, first.batch, data)).rejects.toThrow(/scores/);
          data.set("displayed", "3");
          data.set("partial", "1");
          data.set("observed", "2");
          await expect(pilotAction(ctx, first.batch, data)).rejects.toThrow(/Partial/);
          data.set("observed", "1");
          await pilotAction(ctx, first.batch, data);
          expect((await report(ctx, first.batch)).pilot).toMatchObject({
            signed_by: ctx.userId,
            signoff: { sample: { version: source.version } },
          });
        },
        async (exam) => {
          await saveAssessmentArrangementFixture(
            ctx,
            exam.id,
            exam.parts.map((part) => ({
              ...part,
              options: { ...part.options, answerFeedbackRelease: "never" },
            })),
          );
        },
        undefined,
        {
          ids: result.itemResults.map((r) => r.questionId),
          handoff: process.env["QFLOW_HARBOR_TEST_PILOT"] === "1" ? publishPilot : undefined,
        },
      );
      const again = await analyze("BIO", first.batch);
      expect(again.totals.unchanged).toBe(2);
      const row = again.records[0];
      await expect(enqueueMigrationCommit(ctx, row.run, [row.id], true)).rejects.toThrow(
        /repeated/,
      );
      await pilotAction(
        ctx,
        again.batch,
        form("decide", {
          item: row.id,
          choice: "reuse",
          reason: "Identical source",
          revision: committed.records[0].revision ?? "",
        }),
      );
      const sibling = again.records[1];
      await expect(
        pilotAction(
          ctx,
          again.batch,
          form("decide", { item: sibling.id, choice: "copy", reason: " " }),
        ),
      ).rejects.toThrow();
      await pilotAction(
        ctx,
        again.batch,
        form("decide", { item: sibling.id, choice: "exclude", reason: "Already in the final" }),
      );
      const reused = await report(ctx, again.batch);
      expect(reused.records[1]).toMatchObject({
        choice: "exclude",
        decision: "rejected",
        reason: "Already in the final",
        outstanding: false,
      });
      expect(reused.totals).toMatchObject({ created: 0, reused: 1 });
      expect(reused.records[0].revision).toBe(committed.records[0].revision);
      const body = {
        type: "single_select",
        title: "Locally reviewed",
        itemLanguage: newAuthoringItemLanguage(),
        bodyHtml: "<p>Which structure contains DNA?</p>",
        choices: [
          { id: "a", text: "Nucleus" },
          { id: "b", text: "Cell wall" },
        ],
        correctId: "a",
      };
      await saveQuestionRevisionFixture(ctx, {
        questionId: result.itemResults[0].questionId,
        title: body.title,
        body,
        qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "local" }),
        draftState: "published",
        provenance: { _tag: "Revision", operation: "revised", expectedParentRevision: 1 },
      });
      const local = await analyze("BIO");
      expect(local.records[0]).toMatchObject({
        change: "unchanged",
        candidate: { localEdit: true },
        canReuse: false,
      });
      await expect(
        pilotAction(
          ctx,
          local.batch,
          form("decide", {
            item: local.records[0].id,
            choice: "reuse",
            revision: committed.records[0].revision ?? "",
            reason: "Old source",
          }),
        ),
      ).rejects.toThrow(/reuse/);
      files["items/cell.xml"] = strToU8(
        strFromU8(files["items/cell.xml"]).replace(">a</qti-value>", ">b</qti-value>"),
      );
      const edited = await analyze("BIO");
      expect(edited.records[0]).toMatchObject({
        change: "changed",
        canReuse: false,
        needsResolution: true,
      });
      const changed = edited.records[0];
      await pilotAction(
        ctx,
        edited.batch,
        form("decide", {
          item: changed.id,
          choice: "copy",
          reason: "New key requires separate review",
        }),
      );
      expect((await report(ctx, edited.batch)).records[0]).toMatchObject({
        choice: "copy",
        decision: "accepted",
        needsResolution: false,
      });
      expect((await analyze("CHEM")).totals).toMatchObject({ new: 2, duplicates: 0 });
      expect(
        await db.select().from(questions).where(eq(questions.tenantId, ctx.tenantId)),
      ).toHaveLength(2);
    } finally {
      await db.delete(migrationBatches).where(eq(migrationBatches.tenantId, ctx.tenantId));
      await db.delete(editorialEvents).where(eq(editorialEvents.tenantId, ctx.tenantId));
      await db.delete(auditLogs).where(eq(auditLogs.tenantId, ctx.tenantId));
    }
  });
}, 180000);

test("an accessible Moodle image survives inventory and a missing image can be deferred while its sibling commits", async () => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";
  const source =
    "<quiz>" +
    ["map", "missing"]
      .map(
        (name, i) =>
          `<question type="multichoice"><name><text>Map ${i}</text></name><questiontext format="html"><text><![CDATA[Which city? <img alt="Capital of France" src="@@PLUGINFILE@@/${name}.png"/>]]></text>${i ? "" : '<file name="map.png" path="/" encoding="base64">' + png + "</file>"}</questiontext>${moodleChoices}</question>`,
      )
      .join("") +
    "</quiz>";
  await withBankReviewSource(
    { filename: "cities.xml", mime: "application/xml", bytes: strToU8(source) },
    "moodle_xml",
    async (ctx, run) => {
      const itemRun = await getMigrationRun(ctx, run);
      if (!itemRun) throw Error("Missing run");
      const id = itemRun.batchId;
      await start(ctx, id);
      const view = await report(ctx, id);
      expect(view.assets).toHaveLength(1);
      const [good, bad] = view.records;
      expect(good.readiness).toBe("ready");
      expect(bad.warnings).toContain("LMS_MEDIA_REVIEW");
      expect(bad.readiness).toBe("blocked");
      await pilotAction(
        ctx,
        id,
        form("decide", { item: bad.id, choice: "defer", reason: "Obtain missing map" }),
      );
      await updateMigrationItems(
        ctx,
        run,
        [good.id],
        { kind: "accept" },
        {
          [good.id]: { contentHash: good.hash, contextHash: good.context, decision: good.decision },
        },
      );
      await approve(ctx, id, run);
      await commitMigrationRun(ctx, run, {
        storage: createMemoryObjectStorage(),
        approvedItemIds: [good.id],
        approval: true,
      });
      const saved = await report(ctx, id);
      expect(saved.totals).toMatchObject({ outstanding: 1, created: 1 });
      expect(saved.records[0].revision).toBeTruthy();
      expect(saved.records[1]).toMatchObject({ revision: null, choice: "defer" });
    },
  );
});
test("48,290 inputs reconcile exactly and the final exception survives serialization", async () => {
  const items: PilotItem[] = Array.from({ length: 48290 }, (_, i) => ({
    id: String(i),
    run: "run",
    position: i + 1,
    filename: "intro.zip",
    href: i + ".xml",
    identifier: String(i),
    hash: String(i),
    exact: null,
    title: "Similar stem",
    type: "single_select",
    scoring: "all_or_nothing",
    categories: [],
    readiness: i < 46821 ? "ready" : i < 47925 ? "minor_review" : "blocked",
    warnings: i < 47925 ? [] : ["MISSING_CORRECT"],
    decision: "pending",
    reason: null,
    reviewer: null,
    choice: null,
    context: "",
    question: null,
    revision: null,
    owner: null,
  }));
  const startTime = performance.now(),
    before = process.memoryUsage().heapUsed;
  const report = reconcile(items, []);
  const output = await manifestResponse({ batch: "scale", ...report }).text();
  console.log({
    milliseconds: performance.now() - startTime,
    heapDelta: process.memoryUsage().heapUsed - before,
    bytes: output.length,
  });
  expect(report.totals).toMatchObject({
    ready: 46821,
    converted: 1104,
    decision: 365,
    duplicates: 0,
  });
  const downloaded = JSON.parse(output);
  expect(downloaded.records).toHaveLength(48290);
  expect(new Set(downloaded.records.map((r: PilotItem) => r.id)).size).toBe(48290);
  expect(downloaded.records[48289]).toMatchObject({
    position: 48290,
    warnings: ["MISSING_CORRECT"],
  });
});
