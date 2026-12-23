import { saveUpload } from "../lib/uploads.ts";
import { createMemoryObjectStorage } from "./memory_object_storage.ts";
import { buildAssessmentPackage } from "../lib/export/assessment_package.ts";
import { uploadsTable } from "../lib/db/schema.ts";
import { publicationReview, bindSignedExport } from "../lib/services/exam_review_publication.ts";
import { readPrintSource } from "../lib/services/assessment_print_source.ts";
import { parsePrintQuestion } from "../lib/print/print_question.ts";
import { groupResults, type Evidence } from "../lib/post_exam.ts";
import { afterAll, test, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { shutdownDb, db } from "../lib/db.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { groupWorkspace } from "../lib/services/question_groups.ts";
import { bindings } from "../lib/services/group_bindings.ts";
import { examUses } from "../lib/services/post_exam_identity.ts";
import { exposure } from "../lib/question_groups.ts";
afterAll(() => shutdownDb());
test(
  "pinned reading and staged programming groups isolate repeated questions and private material",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const call = async (c: Record<string, unknown>) => {
        const r = await groupWorkspace(ctx, c);
        if (!r.view) throw Error(JSON.stringify(r));
        return r.view;
      };
      const source = {
        title: "Trace the loop",
        mode: "staged",
        note: "private marking rubric",
        exhibits: [
          {
            kind: "code",
            label: "Listing",
            text: "for x in y:\n    print(x < 5)",
            visible: [1, 2, 3],
          },
          { kind: "table", label: "Result", text: "Input\tOutput\n7\tFalse", visible: [2, 3] },
          { kind: "text", label: "Teacher", text: "private solution", visible: [] },
        ],
      };
      await withPublishedExam(
        ctx,
        97,
        async ({ exam, built, input, receipt }) => {
          const uses = await examUses(db, ctx, exam);
          expect(uses).toHaveLength(100);
          const paper = await readPrintSource(ctx, exam.id);
          if (!paper.ok) throw Error(paper.code);
          const result = paper.value.parts[0].placements[38];
          if (result.kind !== "question") throw Error("Question missing on paper");
          expect(result.xml).toContain("Output = False");
          expect(result.xml).not.toContain("private");
          expect(parsePrintQuestion(result.xml)).toMatchObject({ ok: true });
          const stats = {
            scored: 15,
            sampleSize: 15,
            fullCredit: 8,
            pointBiserial: null,
            unavailable: null,
          };
          const evidence: Evidence = {
            actor: ctx.userId,
            at: "now",
            finished: "now",
            attempts: 15,
            id: 1,
            minimum: 5,
            items: uses.slice(37, 40).map((u) => ({
              itemId: u.resource!,
              href: u.resource!,
              decision: null,
              event: null,
              correction: null,
              statistics: { original: stats, current: stats },
              uses: [u],
            })),
          };
          expect(groupResults(evidence)[0]).toMatchObject({ original: 4, current: 4 });
          evidence.items[0].correction = "exclude-from-score";
          expect(groupResults(evidence)[0]).toMatchObject({ original: 4, current: 2 });
          evidence.items[0].correction = null;
          expect(groupResults(evidence)[0].current).toBe(4);
          evidence.items[1].statistics = null;
          expect(groupResults(evidence)[0].current).toBeNull();
          expect(built.receipt.packageDiagnosticCodes).toContain(
            "qflow.export.stage_lock_requires_deliver",
          );
          const gate = await publicationReview(ctx, exam);
          expect(await bindSignedExport(ctx, gate, receipt.receiptId)).toBe(true);
          const files = unzipSync(built.artifact.bytes);
          const xml = uses
            .slice(37, 40)
            .map((m) => strFromU8(files["items/" + m.resource + ".xml"]));
          expect(xml[0]).toContain("    print(x &lt; 5)");
          expect(xml[0]).not.toContain("Result");
          expect(xml[1]).toContain("<th>Output</th>");
          for (const file of Object.values(files))
            expect(strFromU8(file)).not.toContain("private ");
          const [pin] = await bindings(db, ctx.tenantId, exam.id);
          const id = pin.groupId;
          const storage = createMemoryObjectStorage();
          const image = (name: string, color: string) =>
            saveUpload(
              ctx,
              new TextEncoder().encode(
                '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"><rect width="32" height="18" fill="' +
                  color +
                  '"/></svg>',
              ),
              {
                name,
                type: "image/svg+xml",
                storage,
                runtime: { bindings: { QFLOW_UPLOAD_BASE: "/uploads" } },
              },
            );
          const shared = await image("chart.svg", "blue"),
            privateCopy = await image("answer-arrow.svg", "red");
          try {
            const withImages = {
              action: "save",
              title: "Visual interpretation",
              mode: "shared",
              members: pin.version.members.slice(0, 2).map((m) => m.revisionId),
              exhibits: [
                {
                  kind: "image",
                  label: "Chart",
                  text: "Blue rectangle",
                  src: shared.url,
                  visible: [1, 2],
                },
                {
                  kind: "image",
                  label: "Key",
                  text: "private answer",
                  src: privateCopy.url,
                  visible: [],
                },
              ],
            };
            const group = (await call(withImages)).groups.at(-1)!;
            const attached = await call({
              action: "insert",
              id: group.id,
              exam: exam.id,
              part: exam.parts[0].id,
              revision: 1,
            });
            const updated = (await getAssessment(ctx, exam.id))!;
            const archived = await buildAssessmentPackage({
              ...input,
              assessment: updated,
              readUploadBytes: (file) => storage.readObject(file.path),
            });
            if (!archived.ok) throw Error("Broken image package");
            const entries = unzipSync(archived.artifact.bytes);
            expect(Object.keys(entries).filter((p) => p.endsWith("-chart.svg"))).toHaveLength(1);
            expect(Object.keys(entries).join()).not.toContain("answer-arrow");
            const content = Object.values(entries)
              .map((file) => strFromU8(file))
              .join("");
            expect(content).not.toContain("private answer");
            expect(content).not.toContain(privateCopy.id);
            expect(
              await bindSignedExport(ctx, await publicationReview(ctx, updated), receipt.receiptId),
            ).toBe(false);
            const again = await examUses(db, ctx, updated);
            expect(again[37].question).toBe(again[100].question);
            expect(again[37].resource).not.toEqual(again[100].resource);
            expect(strFromU8(entries["items/" + again[100].resource + ".xml"])).not.toContain(
              "Listing",
            );
            expect(strFromU8(entries["items/" + again[37].resource + ".xml"])).not.toContain(
              "Blue rectangle",
            );
            await call({
              action: "remove",
              id: group.id,
              instance: attached.exam!.instances.find((x) => x.groupId === group.id)!.instance,
              exam: exam.id,
            });
          } finally {
            for (const upload of [shared, privateCopy])
              await db.delete(uploadsTable).where(eq(uploadsTable.id, upload.id));
          }
          const newer = {
            ...source,
            action: "save",
            id,
            members: pin.version.members.map((m) => m.revisionId),
            mode: "shared",
            exhibits: [
              { kind: "text", label: "Reading", text: "Second edition", visible: [1, 2, 3] },
            ],
          };
          await call(newer);
          expect((await bindings(db, ctx.tenantId, exam.id))[0].revision).toBe(1);
          await withPublishedExam(
            ctx,
            27,
            async ({ exam: second }) => {
              const [other] = await bindings(db, ctx.tenantId, second.id);
              expect(other.revision).toBe(1);
              const change = {
                exam: second.id,
                part: second.parts[0].id,
                id,
                instance: other.instance,
                revision: 2,
              };
              const v = await call({ ...change, action: "adopt" });
              expect(v.exam?.instances[0].revision).toBe(2);
              expect(exposure(pin.version, v.groups.find((g) => g.id === id)!.versions[1])).toEqual(
                {
                  questions: 3,
                  exhibits: 0,
                },
              );
              expect((await bindings(db, ctx.tenantId, exam.id))[0].revision).toBe(1);
              const result = await call({ ...change, action: "remove" });
              expect(result.exam?.count).toBe(27);
              await call({ action: "hold", id, reason: "Check answer leak" });
              expect((await publicationReview(ctx, exam)).status).toBe("held");
              expect((await groupWorkspace(ctx, { ...change, action: "insert" })).status).toBe(409);
            },
            async (e) => {
              await call({ action: "insert", exam: e.id, part: e.parts[0].id, id, revision: 1 });
            },
          );
        },
        async (e) => {
          const v = await call({ action: "list", exam: e.id });
          const ids = v.bank.slice(0, 3).map((m) => m.revisionId);
          const save = { action: "save", ...source, members: ids };
          expect((await groupWorkspace(ctx, { ...save, members: [ids[0], ids[0]] })).status).toBe(
            409,
          );
          expect((await groupWorkspace(ctx, { ...save, mode: "shared" })).status).toBe(409);
          const id = (await call(save)).groups[0].id;
          const insert = {
            action: "insert",
            exam: e.id,
            part: e.parts[0].id,
            id,
            revision: 1,
            before: e.parts[0].placements[37].id,
            targets: ids.map(() => "systems"),
          };
          const view = await call(insert);
          expect(view.exam?.points).toBe(102);
          const pin = view.exam!.instances[0];
          const move = { ...insert, action: "move", instance: pin.instance };
          const moved = await call({ ...move, before: e.parts[0].placements[0].id });
          expect(moved.exam?.parts[0].placements.slice(0, 3).map((p) => p.id)).toEqual(
            pin.placements,
          );
          await call(move);
          expect(view.exam?.parts[0].placements.slice(37, 40).map((p) => p.id)).toEqual(
            pin.placements,
          );
          expect((await groupWorkspace(ctx, { ...insert, before: pin.placements[1] })).status).toBe(
            409,
          );
        },
        { 1: 2 },
      );
    }),
  60000,
);

import { eq } from "drizzle-orm";
import { assessmentParts } from "../lib/db/schema.ts";
import { assessmentArrangementVersion } from "../lib/assessment_arrangement_version.ts";
import { AssessmentQuestionOrderPreviews } from "../lib/services/assessment_question_order_preview.ts";
import { withRequestExam } from "./helpers/request_exam.ts";
import { questionRequest } from "../lib/services/question_requests.ts";
import { parseRequest } from "../lib/question_requests.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";
import { captureReview } from "../lib/services/exam_review.ts";
import { slotChanges } from "../lib/exam_review.ts";
import { makeupExam } from "../lib/services/assessment_makeup.ts";
import { compareMakeup } from "../lib/assessment_makeup.ts";
import { deleteAssessment } from "./assessment_fixture.ts";
test(
  "grouping in place preserves alignment and gives an assigned writer only that stage's context; a later edit leaves earlier approvals intact",
  () =>
    withRequestExam(async (ctx, [writer, reviewer, other], exam, part) => {
      const call = async (c: Record<string, unknown>) => {
        const r = await groupWorkspace(ctx, { exam, part, ...c });
        if (!r.view) throw Error(JSON.stringify(r));
        return r.view;
      };
      const first = (await call({ action: "list" })).exam!.parts[0].placements.slice(90, 93);
      const members = first.map((p) => p.revisionId);
      const create = {
        action: "save",
        title: "Reading",
        mode: "staged",
        members,
        exhibits: [
          { label: "Passage", kind: "text", visible: [1, 2, 3], text: "Visible text" },
          { label: "Reveal", kind: "text", visible: [3], text: "Later report" },
          { label: "Instructor", kind: "text", visible: [], text: "Secret" },
        ],
      };
      const bank = (await call(create)).groups[0];
      const placed = await call({
        action: "attach",
        id: bank.id,
        revision: 1,
        before: first[0].id,
      });
      expect(placed.exam!.count).toBe(97);
      expect(placed.exam!.instances[0].placements).toEqual(first.map((p) => p.id));
      const command = parseRequest({
        action: "plan",
        exam,
        target: "renal",
        stagePlacement: first[0].id,
        settings: { reuse: true, rationale: false, points: 1 },
        allocations: [
          {
            count: 1,
            writer: writer.userId,
            reviewer: reviewer.userId,
            due: "2030-01-01",
            instructions: "Interpret the passage",
          },
        ],
      })!;
      const r = await questionRequest(ctx, command);
      if (!("view" in r)) throw Error(r.reason);
      const id = r.view.detail!.id;
      expect((await questionRequest(ctx, { action: "issue", id })).status).toBe(200);
      const brief = await questionRequest(writer, { action: "inspect", id });
      expect(JSON.stringify(brief)).toContain("Visible text");
      expect(JSON.stringify(brief)).not.toMatch(/Later report|Secret/);
      expect((await questionRequest(other, { action: "inspect", id })).status).toBe(403);
      const review = async () => captureReview(db, ctx, (await getAssessment(ctx, exam))!);
      const original = await review();
      const revision = structuredClone(bank.versions[0]);
      revision.exhibits[1].text = "Updated report";
      await call({ ...revision, members, id: bank.id, action: "save" });
      expect((await review()).fingerprint).toBe(original.fingerprint);
      const adopt = {
        action: "adopt",
        id: bank.id,
        revision: 2,
        instance: placed.exam!.instances[0].instance,
        targets: first.map((p) => p.target),
      };
      await call(adopt);
      const updated = await review();
      expect(
        updated.slots.flatMap((s, j) => (slotChanges(original.slots[j], s).length ? [j] : [])),
      ).toEqual([92]);
      const changeBoundary = structuredClone(revision);
      changeBoundary.exhibits[1].visible = [2, 3];
      await call({ ...changeBoundary, members, id: bank.id, action: "save" });
      await call({ ...adopt, revision: 3 });
      const released = await review();
      expect(
        released.slots.flatMap((s, j) => (slotChanges(updated.slots[j], s).length ? [j] : [])),
      ).toEqual([91]);
      await call(adopt);
      const makeup = await makeupExam(ctx, exam, { action: "create", title: "Second sitting" });
      if (makeup.value.kind !== "created") throw Error("Cannot copy exam");
      const copy = makeup.value.id;
      try {
        const copied = (await bindings(db, ctx.tenantId, copy))[0];
        expect(copied.revision).toBe(2);
        expect(copied.placements[0]).not.toBe(first[0].id);
        const inspect = await makeupExam(ctx, copy, { action: "inspect" });
        if (inspect.value.kind !== "view") throw Error("Missing comparison");
        expect(compareMakeup(inspect.value.view)).toMatchObject({
          reusedGroups: 1,
          reusedExhibits: 2,
        });
        // The same exhibits survive a full replacement of the member questions.
        const available = (await call({ action: "list" })).bank.slice(0, 3);
        await call({
          ...revision,
          members: available.map((m) => m.revisionId),
          id: bank.id,
          action: "save",
        });
        await call({
          ...adopt,
          exam: copy,
          part: (await getAssessment(ctx, copy))!.parts[0].id,
          revision: 4,
          instance: copied.instance,
        });
        const extra = await makeupExam(ctx, copy, { action: "inspect" });
        if (extra.value.kind !== "view") throw Error("Missing comparison");
        const comparison = compareMakeup(extra.value.view);
        expect(comparison.reusedExhibits).toBe(2);
        expect(comparison.reusedGroups).toBe(1);
        const changed = comparison.rows[90];
        expect(changed.status).toBe("shared");
        const accepted = await makeupExam(ctx, copy, {
          action: "review",
          id: changed.id,
          revisionId: changed.revisionId,
          reason: "Familiar data is intentional",
        });
        if (accepted.value.kind !== "view") throw Error("Missing accepted review");
        expect(compareMakeup(accepted.value.view).rows[90].review?.actor).toBe(ctx.userId);
        await db
          .update(assessmentParts)
          .set({ options: { shuffleQuestions: true } })
          .where(eq(assessmentParts.id, part));
        const version = await assessmentArrangementVersion(
          exam,
          (await getAssessment(ctx, exam))!.parts,
        );
        const positions = new Set<number>();
        for (const seed of [4, 8, 12]) {
          const preview = await new AssessmentQuestionOrderPreviews(db).preview(
            ctx,
            exam,
            version,
            { seed },
          );
          if (!preview.ok) throw Error(preview.code);
          const ids = preview.value.parts[0].questions.map((q) => q.placementId);
          const start = ids.indexOf(first[0].id);
          positions.add(start);
          expect(ids.slice(start, start + 3)).toEqual(first.map((p) => p.id));
        }
        expect(positions.size).toBeGreaterThan(1);
      } finally {
        await deleteAssessment(ctx, copy);
      }
    }),
  30000,
);
