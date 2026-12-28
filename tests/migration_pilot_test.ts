import { departmentAction, departmentManifest } from "../lib/import/department_actions.ts";
import { checks } from "../lib/import/department_contract.ts";
import { renderPage } from "./helpers/render_page.tsx";
import { saveQuestionRevisionFixture } from "./question_revision_fixture.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { withBankReviewSource } from "./helpers/bank_review_import.ts";
import { moodleChoices } from "./helpers/lms_import.ts";
import { saveAssessmentArrangementFixture } from "./helpers/assessment_arrangement.ts";
import { unzipSync, strToU8, strFromU8 } from "fflate";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { exercisePilot, publishPilot } from "./helpers/pilot_delivery.ts";
import { importBatchPageRoute, manifestResponse } from "../lib/http/routes/import_pages/batch.tsx";
import { makeHttpRequest } from "./helpers/http_route.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { expect, test, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { auditLogs, migrationBatches, questions } from "../lib/db/schema.ts";
import { editorialEvents } from "../lib/db/bank_schema.ts";
import { getMigrationBatch } from "../lib/import/migration_batches.ts";
import { enqueueMigrationCommit } from "../lib/import/migration_commit_job.ts";
import { commitMigrationRun } from "../lib/import/migration_run_commit.ts";
import { getMigrationRun } from "../lib/import/migration_run_queries.ts";
import { updateMigrationItems } from "../lib/import/migration_run_review.ts";
import { pilotAction } from "../lib/import/pilot_actions.ts";
import { reconcile, type PilotItem } from "../lib/import/pilot_reconciliation.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { withBankReviewImport } from "./helpers/bank_review_import.ts";
import { createMemoryObjectStorage } from "./memory_object_storage.ts";
import { qtiOrganizationPackage } from "./helpers/qti_organization_package.ts";
import { form, start, report, approve, scienceFiles, ingest } from "./helpers/migration_pilot.ts";
afterAll(async () => await shutdownDb());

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
    const files = await scienceFiles();
    async function analyze(course: string, template?: string) {
      const batch = await ingest(ctx, storage, files, "science.zip");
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

test("department baseline links across courses, survives renamed files and flags a changed key before cutover", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const storage = createMemoryObjectStorage(),
      files = await scienceFiles();
    async function move(id: string, action: string, values: Record<string, string> = {}) {
      const data = form("", values);
      data.set("action", "move-" + action);
      for (const name of ["contract", "sheet"])
        if (values[name]) data.set(name, new File([values[name]], name + ".json"));
      await departmentAction(ctx, id, data);
    }
    async function load(
      course: string,
      name: string,
      template = "",
      extra = {},
      passage = "Shared passage",
    ) {
      const manifest = strFromU8(files["imsmanifest.xml"])
        .replace(
          '<file href="items/cell.xml"/>',
          '<file href="items/cell.xml"/><dependency identifierref="passage"/>',
        )
        .replace(
          "</resources>",
          '<resource identifier="passage" type="webcontent" href="assets/passage.svg"><file href="assets/passage.svg"/></resource></resources>',
        );
      const batch = await ingest(
        ctx,
        storage,
        {
          ...files,
          "imsmanifest.xml": strToU8(manifest),
          "assets/passage.svg": strToU8(
            '<svg xmlns="http://www.w3.org/2000/svg"><text>' + passage + "</text></svg>",
          ),
        },
        name,
      );
      await start(ctx, batch.id, course);
      const contract = template
        ? extra
        : {
            fields: { points: "MAXSCORE" },
            losses: [
              {
                field: "stages",
                detail: "Section timer",
                repair: "Confirm equivalent stage timing",
              },
            ],
            objectives: { cell: "Science / Biology / Cells" },
            paths: { cell: "Biology / Cells" },
            history: [
              {
                source: "Annual",
                population: "BIO",
                date: "2025-06-10",
                denominator: 64,
                revision: "2025",
                metric: "facility",
                value: 0.68,
                id: "cell",
              },
            ],
          };
      await move(batch.id, "configure", {
        department: "Science",
        source: "Bank",
        identifier: "identifier",
        extent: "partial",
        version: "3",
        contract: JSON.stringify(contract),
        template,
      });
      return report(ctx, batch.id);
    }
    try {
      const first = await load("BIO", "science.zip");
      await expect(move(first.batch, "freeze")).rejects.toThrow(/Reconcile/);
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

      await move(first.batch, "freeze");
      const frozen = await report(ctx, first.batch);
      expect(frozen.move?.baseline?.totals.created).toBe(2);
      expect(frozen.move?.contract.unavailable.map((u) => u.field)).toEqual(["authorship"]);
      const screen = await importBatchPageRoute.handle(
        makeHttpRequest(
          new Request("http://local/imports/batches/" + first.batch + "?department=1"),
          {
            auth: ctx,
            params: { id: first.batch },
            render: (node) => new Response(renderPage(node)),
          },
        ),
      );
      expect(await screen.text()).toContain("Download department reconciliation");
      await withEnrichmentWorkspace(async (other) => {
        await expect(departmentManifest(other, first.batch)).rejects.toThrow();
        await expect(
          move(first.batch, "accept", { minutes: "12", reason: "No practice" }),
        ).rejects.toThrow();
      });
      if (process.env["QFLOW_HARBOR_TEST_PILOT"] === "1")
        await withPublishedExam(
          ctx,
          2,
          async ({ source, receipt }) => {
            const blank = await importBatchPageRoute.handle(
              makeHttpRequest(
                new Request(
                  "http://local/imports/batches/" +
                    first.batch +
                    "?department=template&receipt=" +
                    receipt.receiptId,
                ),
                { auth: ctx, params: { id: first.batch } },
              ),
            );
            expect(blank.headers.get("cache-control")).toContain("no-store");
            expect((await blank.json())[0]).toEqual({
              label: "full",
              attempt: "",
              total: null,
              items: [1, 2].map((position) => ({
                position,
                score: null,
                answered: null,
                explanation: null,
              })),
            });
            const trials = await exercisePilot(source.version);
            const state = process.env["QFLOW_DELIVERY_STATE_URL"],
              secret = process.env["QFLOW_DELIVERY_SIGNING_SECRET"];
            process.env["QFLOW_DELIVERY_STATE_URL"] = "http://127.0.0.1:8787/internal/qflow/state";
            process.env["QFLOW_DELIVERY_SIGNING_SECRET"] =
              process.env["QFLOW_HARBOR_TEST_SIGNING_SECRET"]!;
            try {
              const args = { receipt: receipt.receiptId, sheet: JSON.stringify(trials) };
              const bad = structuredClone(trials);
              bad[2].items[0].score = 1;
              bad[2].items[1].score = 0;
              await expect(
                move(first.batch, "verify", { ...args, sheet: JSON.stringify(bad) }),
              ).rejects.toThrow(/partial, item 1/);
              const wrongFeedback = structuredClone(trials);
              wrongFeedback[0].items[1].explanation = "Different explanation";
              await expect(
                move(first.batch, "verify", { ...args, sheet: JSON.stringify(wrongFeedback) }),
              ).rejects.toThrow(/full, item 2/);
              await move(first.batch, "verify", args);
              const sign = { reason: "Department accepted", minutes: "45" };
              await expect(move(first.batch, "accept", sign)).rejects.toThrow();
              await expect(
                move(first.batch, "accept", {
                  ...sign,
                  ...Object.fromEntries(checks.map((k) => [k, "on"])),
                }),
              ).rejects.toThrow(/repair evidence/);
              await move(first.batch, "accept", {
                "repair-loss-0": "Timing reviewed for the practice form",
                ...sign,
                ...Object.fromEntries(checks.map((k) => [k, "on"])),
              });
              const active = await report(ctx, first.batch);
              expect(active.department[0].current).toBe(true);
              expect(active.move?.verification).toMatchObject({
                observations: trials.map((t) => ({ total: t.total })),
              });
              await move(first.batch, "restore", { reason: "Return to source", minutes: "10" });
              const restored = await report(ctx, first.batch);
              expect(restored.department[0].current).toBe(false);
              expect(restored.department[0].decisions.map((d) => d.action)).toEqual([
                "restore",
                "accept",
              ]);
              expect(restored.move?.verification).toEqual(active.move?.verification);
            } finally {
              if (state === undefined) delete process.env["QFLOW_DELIVERY_STATE_URL"];
              else process.env["QFLOW_DELIVERY_STATE_URL"] = state;
              if (secret === undefined) delete process.env["QFLOW_DELIVERY_SIGNING_SECRET"];
              else process.env["QFLOW_DELIVERY_SIGNING_SECRET"] = secret;
            }
          },
          async (exam) => {
            await saveAssessmentArrangementFixture(
              ctx,
              exam.id,
              exam.parts.map((part) => ({
                ...part,
                options: { ...part.options, answerFeedbackRelease: "after-submit" },
              })),
            );
          },
          undefined,
          {
            ids: result.itemResults.map((r) => r.questionId),
            handoff: publishPilot,
          },
        );

      files["tests/assessment.xml"] = unzipSync(await qtiOrganizationPackage({ swapped: true }))[
        "tests/assessment.xml"
      ];
      const again = await load("BIO", "renamed.zip", first.batch, {
        paths: { cell: "New category" },
      });
      expect(again.totals.unchanged).toBe(2);
      expect(again.structure[0].stages[0].order).toEqual(
        [...first.structure[0].stages[0].order].reverse(),
      );
      const shared = await load("CHEM", "also.zip", first.batch);
      expect(shared.records.find((r) => r.identifier === "cell")).toMatchObject({
        canReuse: true,
        objective: "Science / Biology / Cells",
      });
      await move(shared.batch, "link", { run: shared.records[0].run });
      await move(shared.batch, "freeze");
      const linked = await report(ctx, shared.batch);
      expect(linked.totals.reused).toBe(2);
      expect(new Set(linked.records.map((r) => r.revision))).toEqual(
        new Set(frozen.records.map((r) => r.revision)),
      );
      await expect(
        pilotAction(
          ctx,
          shared.batch,
          form("decide", { item: shared.records[0].id, choice: "exclude", reason: "late" }),
        ),
      ).rejects.toThrow(/baseline/);
      const alteredAsset = await load("BIO", "passage.zip", first.batch, {}, "Revised passage");
      expect(alteredAsset.assets).toHaveLength(1);
      expect(alteredAsset.totals.changed).toBe(2);
      expect(alteredAsset.records.some((r) => r.canReuse)).toBe(false);
      files["items/cell.xml"] = strToU8(
        strFromU8(files["items/cell.xml"]).replace(">a</qti-value>", ">b</qti-value>"),
      );
      const changed = await load("BIO", "changes.zip", first.batch);
      expect(changed.records.find((r) => r.identifier === "cell")).toMatchObject({
        change: "changed",
        conflict: true,
        canReuse: false,
      });
      expect(changed.records.find((r) => r.identifier === "energy")?.canReuse).toBe(true);
      const file = await departmentManifest(ctx, changed.batch);
      const manifest = await file.text();
      expect(manifest).not.toMatch(/correctIds|correctId|Reserved explanation|source_xml/);
      expect(JSON.parse(manifest).courses).toHaveLength(5);
      const beforeEdit = await report(ctx, first.batch);
      const body = {
        type: "single_select",
        title: "Revised key",
        itemLanguage: newAuthoringItemLanguage(),
        bodyHtml: "<p>Which structure surrounds a plant cell?</p>",
        choices: [
          { id: "a", text: "Nucleus" },
          { id: "b", text: "Cell wall" },
        ],
        correctId: "b",
      };
      await saveQuestionRevisionFixture(ctx, {
        questionId: frozen.records.find((r) => r.identifier === "cell")!.question!,
        title: body.title,
        body,
        qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "local" }),
        draftState: "published",
        provenance: { _tag: "Revision", operation: "revised", expectedParentRevision: 1 },
      });
      const afterEdit = await report(ctx, first.batch);
      expect(afterEdit.move).toEqual(beforeEdit.move);
      expect(afterEdit.department).toEqual(beforeEdit.department);
      expect(afterEdit.samples).toEqual(beforeEdit.samples);
      await move(shared.batch, "withdraw", { reason: "No longer scheduled", minutes: "5" });
      const archived = await departmentManifest(ctx, shared.batch);
      expect(
        (await archived.json()).courses.find((c: { batch: string }) => c.batch === shared.batch)
          .decisions[0],
      ).toMatchObject({ action: "withdraw", minutes: 5 });
      await expect(move(shared.batch, "link", { run: shared.records[0].run })).rejects.toThrow(
        /unavailable/,
      );
      expect((await report(ctx, first.batch)).move?.baseline).toEqual(frozen.move?.baseline);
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
