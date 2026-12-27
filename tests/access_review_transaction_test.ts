import { afterAll, test, expect } from "vitest";
import { db, shutdownDb } from "../lib/db.ts";
import { saveUpload } from "../lib/uploads.ts";
import { createMemoryObjectStorage } from "./memory_object_storage.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { groupWorkspace } from "../lib/services/question_groups.ts";
import { createMaterializedAssessmentExport } from "../lib/export/authorized_assessment_export_service.ts";
import { exportActorIdFromAuthenticatedUser } from "../lib/export/assessment_export_requirements.ts";
import {
  persistMaterializedAssessmentExport,
  findAssessmentExportReceipt,
} from "../lib/export/assessment_export_receipt_store.ts";
import { publicationReview, bindSignedExport } from "../lib/services/exam_review_publication.ts";
import { parsePrintQuestion } from "../lib/print/print_question.ts";
import { readPrintSource } from "../lib/services/assessment_print_source.ts";
import { deleteAssessment } from "./assessment_fixture.ts";
import { getAssessment, duplicateAssessment } from "../lib/services/assessment_records.ts";
import { accessReview } from "../lib/services/access_review.ts";
import { buildAssessmentPackage } from "../lib/export/assessment_package.ts";
import { strFromU8, unzipSync } from "fflate";
import { eq } from "drizzle-orm";
import { uploadsTable } from "../lib/db/schema.ts";
afterAll(() => shutdownDb());
test(
  "independent placement review isolates the revised series and invalidates an alternative-only edit",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const faculty = await facultyAccounts(ctx);
      const [peer, other] = faculty.accounts;
      const storage = createMemoryObjectStorage();
      const chart = await saveUpload(
        ctx,
        new TextEncoder().encode(
          '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><text x="0" y="20">USD Q1 42 Q2 68</text><rect y="38" width="40" height="42"/><rect x="50" y="12" width="40" height="68"/></svg>',
        ),
        {
          name: "chart.svg",
          type: "image/svg+xml",
          storage,
          runtime: { bindings: { QFLOW_UPLOAD_BASE: "/uploads" } },
        },
      );
      try {
        await withPublishedExam(ctx, 3, async ({ exam, input }) => {
          const call = async (c: Record<string, unknown>) => {
            const result = await groupWorkspace(ctx, c);
            if (!result.view) throw Error(JSON.stringify(result));
            return result.view;
          };
          const members = (await call({ action: "list", exam: exam.id })).bank
            .slice(0, 3)
            .map((m) => m.revisionId);
          const group = (
            await call({
              action: "save",
              mode: "staged",
              title: "Revenue",
              members,
              exhibits: [
                {
                  kind: "image",
                  label: "Quarterly revenue",
                  text: "chart.png",
                  src: chart.url,
                  visible: [1, 2],
                },
                {
                  kind: "table",
                  label: "Revised figures",
                  text: "Quarter\tUSD\nQ1\t91\nQ2\t82",
                  visible: [3],
                },
              ],
            })
          ).groups[0];
          const inserted = await call({
            action: "insert",
            id: group.id,
            exam: exam.id,
            part: exam.parts[0].id,
            revision: 1,
            targets: members.map(() => "systems"),
          });
          const assessment = (await getAssessment(ctx, exam.id))!;
          const source = {
            ...input,
            assessment,
            readUploadBytes: (file: { path: string }) => storage.readObject(file.path),
          };
          const build = () => buildAssessmentPackage(source);
          const inspect = { action: "inspect", target: "Deliver" };
          let view = (await accessReview(ctx, exam.id, inspect)).view!;
          const rows = view.rows.filter((r) => r.stage);
          expect(rows.map((r) => r.stage)).toEqual([1, 2, 3]);
          expect(rows[0].findings.some((f) => f.code === "image")).toBe(true);
          expect(rows[0].related).toContain(rows[1].id);
          let original = {};
          for (const row of view.rows) {
            const images = row.blocks
              .filter((b) => b.image)
              .map((_, index) => ({
                index,
                alt: "Quarterly revenue in USD",
                decorative: false,
                table: "Quarter\tUSD\nQ1\t42\nQ2\t68",
              }));
            const command = {
              ...inspect,
              slot: row.id,
              fingerprint: row.fingerprint,
              edition: view.edition,
              action: "propose",
              resolution: {
                mode: images.length ? "replace" : "confirm",
                images,
                note: "private deliberation",
                owner: "",
                expires: "",
              },
              reviewer: peer.userId,
            };
            if (images.length) original = command;
            const proposed = await accessReview(ctx, exam.id, command);
            if (!proposed.view) throw Error(JSON.stringify([proposed, row.findings]));
            expect((await accessReview(other, exam.id, inspect)).status).toBe(403);
            const approve = {
              ...command,
              action: "approve",
              checked: true,
              edition: proposed.view.edition,
            };
            expect((await accessReview(ctx, exam.id, approve)).status).toBe(403);
            view = (await accessReview(peer, exam.id, approve)).view!;
          }
          expect(view.ready).toBe(true);
          const built = await build();
          if (!built.ok) throw Error(JSON.stringify(built));
          const files = unzipSync(built.artifact.bytes);
          const xml = rows.map((r) => strFromU8(files["items/" + r.resource + ".xml"]));
          expect(xml[0]).toContain("Quarterly revenue in USD");
          expect(xml[1]).toContain(">68</td>");
          expect(xml[0] + xml[1]).not.toContain("Revised figures");
          expect(xml[2]).toContain("Revised figures");
          expect(
            Object.values(files)
              .map((f) => strFromU8(f))
              .join(""),
          ).not.toContain("private deliberation");

          expect(built.receipt.packageDiagnosticCodes).toContain(
            "qflow.access.preserved." + view.edition,
          );
          async function save(targetId: string) {
            const pack = await buildAssessmentPackage({ ...source, targetId });
            if (!pack.ok || pack.preflight._tag !== "Evaluated")
              throw Error("Export failed " + targetId);
            const request = {
              ...source,
              targetId,
              storage,
              authorizedBy: exportActorIdFromAuthenticatedUser(ctx.userId),
              approvedPreflightId: pack.preflight.preflightId,
              createdAt: new Date(),
            };
            if (targetId !== "qti3-conformant") {
              expect(pack.receipt.packageDiagnosticCodes).toContain("qflow.access.omitted");
              expect(
                (
                  await createMaterializedAssessmentExport({
                    ...request,
                    acknowledgementToken: null,
                  })
                ).ok,
              ).toBe(false);
            }
            const result = await createMaterializedAssessmentExport({
              ...request,
              acknowledgementToken: pack.preflight.acknowledgementToken,
            });
            if (!result.ok) throw Error("Approval failed");
            expect((await persistMaterializedAssessmentExport(ctx, result.value)).ok).toBe(true);
            const receipt = result.value.receipt;
            const saved = await findAssessmentExportReceipt(ctx, exam.id, receipt.receiptId);
            expect(saved.ok && JSON.parse(saved.document).packageDiagnosticCodes).toEqual(
              receipt.packageDiagnosticCodes,
            );
            return receipt;
          }
          const receipt = await save("qti3-conformant");
          expect(
            await bindSignedExport(
              ctx,
              await publicationReview(ctx, assessment),
              receipt.receiptId,
            ),
          ).toBe(true);
          await save("qti21-standard");
          const copy = await duplicateAssessment(ctx, exam.id);
          if (copy._tag !== "Duplicated") throw Error("copy");
          try {
            const inherited = (await accessReview(ctx, copy.id, inspect)).view!;
            expect(inherited.rows.every((r) => r.status === "open")).toBe(true);
            expect(inherited.rows.filter((r) => r.candidate?.length)).toHaveLength(2);
            expect(JSON.stringify(inherited)).not.toContain("private deliberation");
          } finally {
            await deleteAssessment(ctx, copy.id);
          }
          const paper = { ...inspect, target: "printable-pack" };
          const print = (await accessReview(ctx, exam.id, paper)).view!;
          const proposed = await accessReview(ctx, exam.id, {
            ...original,
            ...paper,
            action: "propose",
            edition: print.edition,
          });
          const signed = await accessReview(peer, exam.id, {
            ...original,
            ...paper,
            action: "approve",
            edition: proposed.view?.edition,
            checked: true,
          });
          expect(signed.status).toBe(200);
          const output = await readPrintSource(ctx, exam.id);
          expect(output.ok && JSON.stringify(output.value)).toContain("USD = 68");
          if (!output.ok) throw Error(output.code);
          const printed = output.value.parts[0].placements.find((p) => p.id === rows[1].id);
          if (printed?.kind !== "question") throw Error("Missing printed question");
          const parsed = parsePrintQuestion(printed.xml);
          expect(parsed).toMatchObject({ ok: true });
          expect(JSON.stringify(parsed)).toContain("USD = 68");
          expect(JSON.stringify(parsed)).not.toContain("Revised figures");
          expect((await accessReview(ctx, exam.id, original)).status).toBe(409);
          const changed = (
            await accessReview(ctx, exam.id, {
              ...original,
              edition: view.edition,
              resolution: {
                mode: "replace",
                note: "check wording",
                owner: "",
                expires: "",
                images: [{ index: 0, alt: "Revenue by quarter", decorative: false, table: "" }],
              },
            })
          ).view!;
          expect(changed.ready).toBe(false);
          expect(
            await bindSignedExport(
              ctx,
              await publicationReview(ctx, assessment),
              receipt.receiptId,
            ),
          ).toBe(false);
          expect(changed.rows.filter((r) => r.status !== "approved").map((r) => r.id)).toEqual([
            rows[1].id,
          ]);
          const pending = await build();
          expect(pending.ok && pending.receipt.packageDiagnosticCodes).toContain(
            "qflow.access.pending",
          );
          const revision = structuredClone(group.versions[0]);
          revision.exhibits[0].text = "Updated chart";
          await call({ ...revision, action: "save", id: group.id, members });
          await call({
            action: "adopt",
            exam: exam.id,
            part: exam.parts[0].id,
            id: group.id,
            revision: 2,
            instance: inserted.exam!.instances[0].instance,
            targets: members.map(() => "systems"),
          });
          const updated = (await accessReview(ctx, exam.id, inspect)).view!;
          expect(updated.rows.filter((r) => r.status === "stale").map((r) => r.stage)).toEqual([
            1, 2,
          ]);
          expect(updated.rows.find((r) => r.stage === 3)?.status).toBe("approved");
        });
      } finally {
        await db.delete(uploadsTable).where(eq(uploadsTable.id, chart.id));
        await faculty.cleanup();
      }
    }),
  30000,
);
