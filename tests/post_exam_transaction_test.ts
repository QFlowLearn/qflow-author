import { makeupExam } from "../lib/services/assessment_makeup.ts";
import { suggestMakeup } from "../lib/assessment_makeup.ts";
import { afterAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { postExamPublications, organizationMemberships } from "../lib/db/schema.ts";
import { postExam } from "../lib/services/post_exam.ts";
import { publicationReview } from "../lib/services/exam_review_publication.ts";
import { examReview } from "../lib/services/exam_review.ts";
import { getAssessment, duplicateAssessment } from "../lib/services/assessment_records.ts";
import { appendBankSelection } from "../lib/services/assessment_bank_selection.ts";
import { blueprintBank } from "../lib/services/blueprint_bank.ts";
import { setPlacementFollowLatest } from "../lib/services/assessment_structure.ts";
import { saveQuestionRevisionFixture } from "./question_revision_fixture.ts";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import type { RequestContext } from "../lib/tenants.ts";
import type { Command, Snapshot } from "../lib/post_exam.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";

afterAll(() => shutdownDb());

test("completed administrations create independent follow-ups bound to published revisions, with scoped exceptions and fresh permission checks", async () => {
  await withEnrichmentWorkspace(async (ctx) => {
    const {
      accounts: [editor, reader, outsider],
      cleanup,
    } = await facultyAccounts(ctx);
    try {
      await withPublishedExam(
        ctx,
        100,
        async ({ source, snapshot, exam, storage, rows, receipt }) => {
          const schema = "qflow.review-evidence.v1";
          let live: Snapshot | null = snapshot,
            offline = false;
          const read = (
            actor: { userId: string; tenantId: string },
            ref?: { assignment: string; publish: string },
          ) => {
            if (offline) return Promise.reject(Error("offline"));
            if (ref) return Promise.resolve({ schema, source, snapshot: live });
            return Promise.resolve({
              schema,
              sources:
                actor.tenantId === ctx.tenantId && actor.userId !== outsider.userId ? [source] : [],
            });
          };
          const invoke = (actor: RequestContext, command: Command) =>
            postExam(actor, { exam: exam.id }, command, storage, read);
          const success = async (command: Command, actor = ctx) => {
            const r = await invoke(actor, command);
            if (r.status !== 200) expect.unreachable(command.action + " " + r.status);
            return r.view;
          };
          const inspect = { action: "inspect" as const };
          const inspectReview = await examReview(ctx, exam.id, inspect);
          if (inspectReview.status !== 200) expect.unreachable();
          const plan = {
            content: Object.fromEntries(rows.map((r) => [r.id, [reader.userId]])),
            whole: reader.userId,
            approver: ctx.userId,
            due: "2030-01-01",
          };
          expect(
            (
              await examReview(ctx, exam.id, {
                action: "submit",
                round: 0,
                plan,
                fingerprint: inspectReview.view.current.fingerprint,
              })
            ).status,
          ).toBe(200);
          expect(
            (
              await examReview(reader, exam.id, {
                action: "accept",
                round: 1,
                slots: [...rows.map((r) => r.id), "exam"],
              })
            ).status,
          ).toBe(200);
          expect((await examReview(ctx, exam.id, { action: "sign", round: 1 })).status).toBe(200);
          expect((await publicationReview(ctx, exam)).status).toBe("signed");
          const ref = { assignment: source.assignment, publish: source.publish };
          const preview = { action: "preview" as const, ...ref },
            save = { action: "import" as const, ...ref, snapshot: snapshot.id };
          expect((await success(preview)).preview?.items).toHaveLength(100);
          expect((await success(inspect)).books).toHaveLength(0);
          expect((await invoke(ctx, { ...save, snapshot: 0 })).status).toBe(409);
          const first = await success(save);
          expect(first.blocked.map((b) => b.position)).toEqual([38, 90]);
          expect((await publicationReview(ctx, exam)).status).toBe("held");
          const book = first.books[0];
          expect(book.tasks.map((t) => t.decision)).toEqual([
            "retain",
            "revise",
            "reteach",
            "retire",
          ]);
          expect(book.history[0].items[37]).toMatchObject({
            uses: [{ placement: rows[37].id, position: 38 }],
            statistics: {
              original: { fullCredit: 42, pointBiserial: -0.18 },
              current: { fullCredit: 96, pointBiserial: 0 },
            },
          });
          expect((await success(save)).books[0].tasks).toEqual(book.tasks);
          expect((await success(save)).books[0].history).toHaveLength(1);
          const [, revise, teach, retire] = book.tasks;
          const reason = "Faculty rationale";
          const exception = {
            action: "exception" as const,
            note: reason,
            target: first.blocked[0].target,
            ids: [revise.id],
          };
          expect((await invoke(editor, exception)).status).toBe(409);
          expect(
            (await invoke(ctx, { ...exception, target: first.blocked[1].target })).status,
          ).toBe(409);
          expect((await success(exception)).blocked.map((b) => b.position)).toEqual([90]);
          const retired = await success({ action: "retire", ids: [retire.id], note: reason });
          expect(retired.blocked[0].retired).toBe(true);
          expect(
            (
              await invoke(ctx, {
                ...exception,
                ids: [retire.id],
                target: retired.blocked[0].target,
              })
            ).status,
          ).toBe(409);
          await success({ action: "reinstate", ids: [retire.id], note: reason });
          expect((await publicationReview(ctx, exam)).status).toBe("signed");
          const copy = await duplicateAssessment(ctx, exam.id);
          if (copy._tag !== "Duplicated") expect.unreachable();
          try {
            const draft = await getAssessment(ctx, copy.id);
            if (!draft) expect.unreachable();
            expect((await publicationReview(ctx, draft)).status).toBe("held");
          } finally {
            await deleteAssessment(ctx, copy.id);
          }
          await success({
            action: "assign",
            ids: [revise.id, teach.id],
            note: "",
            owner: editor.userId,
            due: "2030-02-01",
          });
          expect(
            (await invoke(reader, { action: "teach", ids: [teach.id], note: reason })).status,
          ).toBe(409);
          await success({ action: "teach", ids: [teach.id], note: reason }, editor);
          const target = await createAssessmentDraft(ctx, { blueprint: exam.blueprint });
          try {
            const partId = (await getAssessment(ctx, target.id))?.parts[0].id;
            if (!partId) expect.unreachable();
            const blocked = { itemId: revise.question, revision: 1 };
            expect(
              (
                await appendBankSelection(ctx, target.id, {
                  partId,
                  items: [{ ...blocked, placementId: crypto.randomUUID(), proposal: null }],
                })
              ).ok,
            ).toBe(false);
            expect(
              (
                await blueprintBank(ctx, target.id, {
                  action: "place",
                  targetId: "systems",
                  ...blocked,
                  confirmed: true,
                  destination: { partId },
                })
              ).status,
            ).toBe(409);
            expect(
              (
                await blueprintBank(ctx, target.id, {
                  action: "place",
                  targetId: "systems",
                  itemId: rows[0].questionId,
                  revision: 1,
                  confirmed: true,
                  destination: { partId },
                })
              ).status,
            ).toBe(201);
            const made = await makeupExam(ctx, target.id, {
              action: "create",
              title: "Alternate form",
            });
            if (made.value.kind !== "created") expect.unreachable();
            const id = made.value.id;
            try {
              const inspection = await makeupExam(ctx, id, { action: "inspect" });
              const search = await makeupExam(ctx, id, {
                action: "search",
                query: "",
                targetId: "systems",
                page: 0,
              });
              if (inspection.value.kind !== "view" || search.value.kind !== "bank")
                expect.unreachable();
              const view = inspection.value.view;
              const slot = view.current.slots[0];
              const candidate = search.value.items.find((c) => c.revisionId === revise.revisionId);
              if (!candidate) expect.unreachable();
              expect(candidate.held).toBe(true);
              expect(suggestMakeup(view, [slot], [candidate]).size).toBe(0);
              expect(suggestMakeup(view, [slot], search.value.items).size).toBe(1);
              expect(
                (
                  await makeupExam(ctx, id, {
                    action: "apply",
                    changes: [
                      {
                        id: slot.id,
                        original: slot.revisionId,
                        revisionId: candidate.revisionId,
                        confirmed: true,
                      },
                    ],
                  })
                ).status,
              ).toBe(409);
              expect(await makeupExam(ctx, id, { action: "inspect" })).toEqual(inspection);
            } finally {
              await deleteAssessment(ctx, id);
            }
          } finally {
            await deleteAssessment(ctx, target.id);
          }
          const body = {
            type: "single_select",
            itemLanguage: newAuthoringItemLanguage(),
            title: "Corrected",
            bodyHtml: "<p>New wording</p>",
            correctId: "A",
            choices: [
              { id: "A", text: "One" },
              { id: "B", text: "Two" },
            ],
          };
          const updated = await saveQuestionRevisionFixture(editor, {
            questionId: revise.question,
            title: body.title,
            body,
            qtiXml: exportQti3TestItemXml("single_select", body, { identifier: "corrected" }),
            draftState: "published",
            provenance: { _tag: "Revision", operation: "revised", expectedParentRevision: 1 },
          });
          await setPlacementFollowLatest(ctx, exam.id, rows[37].id);
          expect((await success(inspect)).blocked).toMatchObject([{ position: 38, revision: 2 }]);
          const approval = {
            action: "approve" as const,
            ids: [revise.id],
            note: reason,
            revisionId: updated.revisionId,
          };
          expect((await invoke(editor, approval)).status).toBe(409);
          expect((await success(approval, reader)).blocked).toEqual([]);
          const edited = await getAssessment(ctx, exam.id);
          if (!edited) expect.unreachable();
          expect((await publicationReview(ctx, edited)).status).toBe("required");
          expect((await success(inspect, outsider)).books).toEqual([]);
          expect((await invoke(outsider, preview)).status).toBe(403);
          const withheld = await postExam(
            outsider,
            { item: revise.question },
            inspect,
            storage,
            read,
          );
          expect(JSON.stringify(withheld)).not.toContain(reason);
          expect(withheld).toMatchObject({ status: 200, view: { restricted: true, books: [] } });
          await db
            .delete(postExamPublications)
            .where(eq(postExamPublications.receiptId, receipt.receiptId));
          expect((await success(preview)).preview?.items[37].uses).toMatchObject([
            { revision: 1, position: 38, placement: null },
          ]);
          live = null;
          expect((await success(preview)).books[0].reopened).toBe(true);
          live = {
            ...snapshot,
            id: 102,
            items: snapshot.items.map((r) =>
              r.event === 38 ? { ...r, event: 102, decision: "retire" } : r,
            ),
          };
          const renewed = await success({ ...save, snapshot: 102 });
          expect(renewed.books[0].history).toHaveLength(2);
          expect(renewed.blocked.map((b) => b.position)).toEqual([38]);
          offline = true;
          expect((await success(inspect)).books).toEqual([]);
          expect((await publicationReview(ctx, edited)).status).toBe("held");
          expect((await invoke(ctx, preview)).status).toBe(503);
          await db
            .delete(organizationMemberships)
            .where(eq(organizationMemberships.userId, reader.userId));
          expect((await invoke(reader, inspect)).status).toBe(403);
        },
      );
    } finally {
      await cleanup();
    }
  });
}, 60000);
