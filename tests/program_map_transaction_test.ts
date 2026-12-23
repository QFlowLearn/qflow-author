import { eq } from "drizzle-orm";
import { db } from "../lib/db.ts";
import { organizationMemberships } from "../lib/db/schema.ts";
import { afterAll, test, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { shutdownDb } from "../lib/db.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { programWorkspace } from "../lib/services/programs.ts";
import { examReview } from "../lib/services/exam_review.ts";
import { buildAssessmentPackage } from "../lib/export/assessment_package.ts";
import { bindSignedExport, publicationReview } from "../lib/services/exam_review_publication.ts";
import { template, coverage } from "../lib/program_map.ts";
afterAll(() => shutdownDb());
test("reviewing a mapping changes publication eligibility without rewriting signed, published or committee records", () =>
  withEnrichmentWorkspace(async (ctx) => {
    const {
      accounts: [teacher, reader, reviewer],
      cleanup,
    } = await facultyAccounts(ctx);
    try {
      const call = async (c: Record<string, unknown>, user = ctx) => {
        const r = await programWorkspace(user, c);
        if (!r.view) throw Error(JSON.stringify([c, r]));
        return r.view;
      };
      const edition = {
        action: "import",
        name: "Medicine",
        period: "Fall",
        provider: "Medicine",
        version: "2027",
        confirmed: true,
        csv: template,
      };
      const id = (await call(edition)).plan!.id;
      const objective = "DATA-04";
      const inspect = { action: "inspect", id };
      await withPublishedExam(
        ctx,
        3,
        async ({ exam, built, receipt, source, input }) => {
          const xml = strFromU8(unzipSync(built.artifact.bytes)["imsmanifest.xml"]);
          expect(xml).toContain("qflow:edition:2027");
          expect(xml).toContain("qflow:edition:2026");
          const signed = await publicationReview(ctx, exam);
          expect(signed.status).toBe("signed");
          expect(await bindSignedExport(ctx, signed, receipt.receiptId)).toBe(true);
          const converted = await buildAssessmentPackage({ ...input, targetId: "canvas-classic" });
          if (!converted.ok) expect.unreachable();
          expect(
            converted.receipt.packageDiagnosticCodes.filter((c) =>
              c.startsWith("qflow.export.program_mapping_unverified."),
            ),
          ).toHaveLength(3);
          const { packet } = await call({
            action: "archive",
            id,
            selection: { mode: "published" },
          });
          expect(packet!.forms[0].reference).toBe(receipt.receiptId);
          const open = { action: "packet", id, packet: packet!.id };
          expect((await programWorkspace(reader, open)).status).toBe(403);
          await call({ action: "reader", reader: reader.userId, grant: true, id });
          await withEnrichmentWorkspace(async (outsider) => {
            expect((await programWorkspace(outsider, open)).status).toBe(403);
            expect((await programWorkspace(outsider, inspect)).status).toBe(403);
          });
          const copy = await call(open, reader);
          expect(copy.plan).toBeUndefined();
          expect(JSON.stringify(copy)).not.toContain("Private decision");
          expect((await programWorkspace(teacher, open)).status).toBe(403);
          expect(
            (await programWorkspace(teacher, { ...inspect, selection: { mode: "scored" } })).status,
          ).toBe(403);
          const rows = packet!.forms[0].uses;
          const programKeys = packet!.forms[0].uses.map((u) => ({
            href: "items/item-" + u.item + "-r1.xml",
            keys: u.tags.map((t) => t.key),
          }));
          const scored = {
            ...inspect,
            selection: { mode: "scored", assignments: { [exam.id]: source.assignment } },
          };
          const read = (_: unknown, request?: unknown) =>
            Promise.resolve(
              request
                ? {
                    schema: "qflow.program-evidence.v1",
                    source,
                    items: programKeys,
                    evidence: { at: "now", status: "Suppressed", counts: null, items: [] },
                  }
                : { schema: "qflow.review-evidence.v1", sources: [source] },
            );
          const result = await programWorkspace(ctx, { ...scored, action: "archive" }, read);
          const privateCopy = { ...open, packet: result.view!.packet!.id };
          expect((await programWorkspace(ctx, privateCopy, read)).status).toBe(200);
          expect((await programWorkspace(reader, privateCopy, read)).status).toBe(403);
          expect(
            (
              await programWorkspace(ctx, privateCopy, () =>
                Promise.resolve({ schema: "qflow.review-evidence.v1", sources: [] }),
              )
            ).status,
          ).toBe(403);
          const offline = await programWorkspace(ctx, scored, () =>
            Promise.reject(Error("Offline")),
          );
          expect(offline.view?.issues).toEqual(["offline"]);
          const revise = {
            id,
            exam: exam.id,
            objective,
            action: "map",
            kind: "reject",
            reason: "Recall only",
            rows: [rows[0]],
          };
          expect((await programWorkspace(reader, revise)).status).toBe(403);
          expect(
            (
              await programWorkspace(teacher, {
                ...revise,
                rows: [{ ...rows[0], revision: crypto.randomUUID() }],
              })
            ).status,
          ).toBe(409);
          await call(revise, teacher);
          const changed = await publicationReview(ctx, exam);
          expect(changed.status).toBe("required");
          expect(await bindSignedExport(ctx, changed, receipt.receiptId)).toBe(false);
          for (const mode of ["signed", "published", "draft"] as const) {
            const current = await call({ ...inspect, selection: { mode } });
            expect(coverage(current.packet!.forms, objective, mode).questions).toBe(
              mode === "draft" ? 2 : 3,
            );
          }
          await call({
            ...edition,
            prior: id,
            version: "2028",
            csv: template.replace("Interpret diagnostic trends", "New interpretation"),
          });
          expect(await call(open, reader)).toEqual(copy);
          await db
            .delete(organizationMemberships)
            .where(eq(organizationMemberships.userId, teacher.userId));
          expect((await programWorkspace(teacher, inspect)).status).toBe(403);
          await call({ action: "reader", reader: reader.userId, grant: false, id });
          expect((await programWorkspace(reader, open)).status).toBe(403);
        },
        async (exam) => {
          const previous = (await call({ ...edition, version: "2026" })).plan!.id;
          for (const pid of [previous, id]) {
            const view = await call({
              action: "course",
              id: pid,
              exam: exam.id,
              course: "Systems II",
              family: "Final",
              alternative: false,
              instructor: teacher.userId,
            });
            const rows = view.packet!.forms[0].uses;
            await call(
              {
                action: "map",
                kind: "confirm",
                id: pid,
                exam: exam.id,
                objective,
                reason: "Private decision",
                rows: pid === previous ? rows.slice(0, 1) : rows,
              },
              teacher,
            );
          }
          const start = await examReview(ctx, exam.id, { action: "inspect" });
          if (start.status !== 200) expect.unreachable();
          const { current } = start.view;
          const slots = current.slots.map((s) => s.id);
          const plan = {
            content: Object.fromEntries(slots.map((s) => [s, [reviewer.userId]])),
            whole: reviewer.userId,
            approver: ctx.userId,
            due: "2030-04-01",
          };
          expect(
            (
              await examReview(ctx, exam.id, {
                action: "submit",
                round: 0,
                fingerprint: current.fingerprint,
                plan,
              })
            ).status,
          ).toBe(200);
          expect(
            (
              await examReview(reviewer, exam.id, {
                action: "accept",
                round: 1,
                slots: [...slots, "exam"],
              })
            ).status,
          ).toBe(200);
          expect((await examReview(ctx, exam.id, { action: "sign", round: 1 })).status).toBe(200);
        },
      );
    } finally {
      await cleanup();
    }
  }));
test(
  "complete fixed forms leave a program short by one across Systems I and II",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const run = async (c: Record<string, unknown>) => {
        const result = await programWorkspace(ctx, c);
        if (!result.view) throw Error(JSON.stringify([c.action, result.reason]));
        return result.view;
      };
      const id = (
        await run({
          action: "import",
          name: "Medicine",
          provider: "Medicine",
          period: "Fall",
          version: "2027",
          csv: template,
          confirmed: true,
        })
      ).plan!.id;
      const objective = "DATA-04";
      await run({
        id,
        action: "requirement",
        objective,
        questions: 5,
        exams: 2,
        external: false,
        owner: "Director",
        reference: "",
        task: "Commission a replacement",
        due: "2030-02-01",
      });
      const enroll = async (exam: string, family: string, numbers: number[]) => {
        const v = await run({
          id,
          action: "course",
          exam,
          course: family,
          family,
          instructor: ctx.userId,
          alternative: false,
        });
        const uses = v.packet!.forms.find((f) => f.exam === exam)!.uses;
        const map = { action: "map", id, exam, objective, reason: "Compare multiple results" };
        await run({
          ...map,
          kind: "confirm",
          rows: uses.filter((u) => numbers.includes(u.position)),
        });
        if (uses.length === 100) {
          await run({ ...map, kind: "reject", rows: [uses[17]], reason: "Recall only" });
          await run({ ...map, kind: "pilot", rows: [uses[89]], reason: "Pilot" });
        }
      };
      await withPublishedExam(
        ctx,
        40,
        () =>
          withPublishedExam(
            ctx,
            100,
            async ({ built }) => {
              expect(
                built.preflight.packageDiagnosticCodes.some((code) =>
                  code.startsWith("qflow.export.unmapped_program_item."),
                ),
              ).toBe(true);
              for (const mode of ["draft", "published"] as const) {
                const packet = (await run({ action: "inspect", id, selection: { mode } })).packet!;
                expect(packet.forms.map((f) => f.uses.length)).toEqual([40, 100]);
                expect(
                  coverage(packet.forms, objective, mode, packet.requirements[objective]),
                ).toMatchObject({ questions: 4, exams: 2, points: 5, short: 1, status: "below" });
              }
            },
            (e) => enroll(e.id, "Systems II", [38, 72, 90]),
            { 38: 2 },
          ),
        (e) => enroll(e.id, "Systems I", [12, 40]),
      );
    }),
  60000,
);
