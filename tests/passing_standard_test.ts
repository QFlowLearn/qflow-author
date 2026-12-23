import { test, expect, afterAll } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { shutdownDb } from "../lib/db.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { standardWorkspace } from "../lib/services/passing_standard.ts";
import { publicationReview, bindSignedExport } from "../lib/services/exam_review_publication.ts";
import { attainable, statistics } from "../lib/passing_standard.ts";
import { duplicateAssessment, getAssessment } from "../lib/services/assessment_records.ts";
import { deleteAssessment } from "./assessment_fixture.ts";
afterAll(() => shutdownDb());

test(
  "three judges, private rounds, weighted recommendation, independent sign-off and exact receipt binding",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const { accounts, cleanup } = await facultyAccounts(ctx);
      let exam = "",
        signature = "";
      const call = (action: string, data: object = {}, actor = ctx) =>
        standardWorkspace(actor, { action, exam, signature, ...data });
      async function ok(...args: Parameters<typeof call>) {
        const r = await call(...args);
        if (!r.view) throw Error(JSON.stringify(r));
        return r.view;
      }
      const judges = accounts.map((a) => a.userId);
      const setup = {
        judges,
        description: "Minimally prepared",
        calibration: "Sample outside the exam",
        minimum: 3,
      };
      const rule = {
        rules: [{ scope: "overall", unit: "points", value: "2.70" }],
        approver: judges[0],
        reason: "Private discussion",
        panel: true,
      };
      try {
        await withPublishedExam(
          ctx,
          3,
          async ({ exam: record, built, receipt }) => {
            const gate = await publicationReview(ctx, record);
            expect(await bindSignedExport(ctx, gate, receipt.receiptId)).toBe(true);
            const xml = Object.values(unzipSync(built.artifact.bytes))
              .map((x) => strFromU8(x))
              .join("");
            expect(xml).not.toContain("Private discussion");
            expect(xml).not.toContain(judges[0]);
            const match = /<!--qflow-standard:(.*?)-->/.exec(xml);
            expect(match).toBeTruthy();
            expect(JSON.parse(atob(match![1]))).toMatchObject({
              rules: [{ value: "2.70", members: [0, 1, 2] }],
              placements: [{ points: 1 }, { points: 2 }, { points: 1 }],
            });
            const copy = await duplicateAssessment(ctx, exam);
            if (copy._tag !== "Duplicated") throw Error("Missing copy");
            try {
              const copied = await ok("read", { exam: copy.id });
              expect(copied.book.copy?.rules).toEqual(rule.rules);
              expect(copied.book.history).toHaveLength(0);
              expect(
                (await publicationReview(ctx, (await getAssessment(ctx, copy.id))!)).status,
              ).toBe("required");
            } finally {
              await deleteAssessment(ctx, copy.id);
            }
            const proposed = await ok("propose", {
              ...rule,
              panel: false,
              rules: [{ scope: "overall", unit: "percent", value: "70" }],
            });
            expect((await publicationReview(ctx, record)).status).toBe("required");
            await ok("approve", { proposedAt: proposed.book.proposal?.at }, accounts[0]);
            expect(
              await bindSignedExport(ctx, await publicationReview(ctx, record), receipt.receiptId),
            ).toBe(false);
          },
          async (record) => {
            exam = record.id;
            const initial = await ok("read");
            signature = initial.signature;
            expect(attainable(initial.form, scopes(initial.form)[0], 2.7)).toBe(3);
            expect(
              attainable(initial.form, { scope: "weighted", label: "", members: [1] }, 1),
            ).toBe(2);

            const slots = initial.form.slots.map((s) => s.id);
            expect(
              (await call("propose", { ...rule, panel: false, approver: ctx.userId })).status,
            ).toBe(409);
            expect(
              (
                await call("propose", {
                  ...rule,
                  panel: false,
                  rules: [{ scope: "overall", unit: "points", value: "4.01" }],
                })
              ).reason,
            ).toBe("rule");
            for (let n = 0; n < 2; n++) {
              await ok("round", setup);
              await ok("rate", { slot: slots[0], value: 0 }, accounts[0]);
              expect(
                (await ok("read", {}, accounts[1])).book.rounds[n].ratings[judges[0]],
              ).toBeUndefined();
              await ok("rate", { slot: slots[1], conflict: true, note: "Conflict" }, accounts[1]);
              expect((await call("close", { reason: "Review" })).reason).toBe("incomplete");
              for (const [i, row] of [
                [80, 50, 90],
                [70, 60, 90],
                [90, 40, 90],
              ].entries())
                for (const [j, value] of row.entries())
                  await ok(
                    "rate",
                    { slot: slots[j], value: n === 0 && i === 0 && j === 0 ? 0 : value },
                    accounts[i],
                  );
              const closed = await ok("close", { reason: "Discussed graph" });
              expect(statistics(closed.book.rounds[n]).total).toBeCloseTo(
                n ? 2.7 : 2.7 - 0.8 / 3,
                10,
              );
            }
            const v = await ok("propose", rule);
            const approval = { proposedAt: v.book.proposal?.at };
            expect((await call("approve", approval)).reason).toBe("separate");
            const signed = await ok("approve", approval, accounts[0]);
            expect(signed.book.history[0].rounds).toHaveLength(2);
          },
          { 2: 2 },
        );
      } finally {
        await cleanup();
      }
    }),
  30000,
);

import { eq } from "drizzle-orm";
import { db } from "../lib/db.ts";
import { organizationMemberships } from "../lib/db/schema.ts";
import { programWorkspace } from "../lib/services/programs.ts";
import { template } from "../lib/program_map.ts";
import { binary, scopes, maximum } from "../lib/passing_standard.ts";

test("only confirmed scored evidence can become a requirement, and changes stop publication and carry just unaffected judgments", () =>
  withEnrichmentWorkspace(async (ctx) => {
    const {
      accounts: [teacher, judge, approver],
      cleanup,
    } = await facultyAccounts(ctx);
    try {
      const plan = await programWorkspace(ctx, {
        action: "import",
        name: "Engineering",
        period: "Fall",
        provider: "Engineering",
        version: "2027",
        confirmed: true,
        csv: template,
      });
      const id = plan.view!.plan!.id;
      await withPublishedExam(
        ctx,
        3,
        async ({ exam, receipt }) => {
          const call = (action: string, more: object = {}, actor = ctx) =>
            standardWorkspace(actor, { exam: exam.id, action, ...more });
          const assignment = await programWorkspace(ctx, {
            action: "course",
            id,
            exam: exam.id,
            course: "Lab",
            family: "Final",
            alternative: false,
            instructor: teacher.userId,
          });
          const rows = assignment.view!.packet!.forms[0].uses;
          const map = (kind: string, index: number) =>
            programWorkspace(teacher, {
              action: "map",
              id,
              exam: exam.id,
              kind,
              objective: "DATA-04",
              rows: [rows[index]],
              reason: "Department review",
            });
          expect((await map("confirm", 0)).status).toBe(200);
          expect((await map("pilot", 1)).status).toBe(200);
          const view = (await call("read")).view!;
          const { signature, form } = view,
            options = scopes(form);
          expect(options).toHaveLength(3);
          expect(options[2].members).toEqual([0]);
          expect(maximum(form, options[0])).toBe(4);
          expect(maximum(form, options[2])).toBe(2);
          expect(binary({ ...form.slots[0], scoring: "partial" })).toBe(false);
          const setup = {
            description: "Entry standard",
            calibration: "Practice",
            minimum: 1,
            judges: [judge.userId],
          };
          await call("round", { signature, ...setup });
          for (const slot of form.slots)
            expect(
              (await call("rate", { signature, slot: slot.id, value: 50 }, judge)).status,
            ).toBe(200);
          await call("close", { signature, reason: "Complete" });
          const proposal = await call("propose", {
            signature,
            approver: approver.userId,
            panel: true,
            reason: "Round up from two",
            rules: [
              { scope: "overall", unit: "percent", value: "70" },
              { scope: options[1].scope, unit: "points", value: "2" },
              { scope: options[2].scope, unit: "points", value: "2" },
            ],
          });
          expect(proposal.status).toBe(200);
          expect(
            (
              await call(
                "approve",
                { signature, proposedAt: proposal.view?.book.proposal?.at },
                approver,
              )
            ).status,
          ).toBe(200);
          const gate = await publicationReview(ctx, exam);
          expect(gate.status).toBe("optional");
          expect(await bindSignedExport(ctx, gate, receipt.receiptId)).toBe(false);
          await withEnrichmentWorkspace(async (outsider) =>
            expect((await call("read", {}, outsider)).view).toBeUndefined(),
          );
          await db
            .update(organizationMemberships)
            .set({ role: "teaching_assistant" })
            .where(eq(organizationMemberships.userId, approver.userId));
          expect((await call("read", {}, approver)).status).toBe(403);
          expect((await publicationReview(ctx, exam)).status).toBe("required");
          await db
            .update(organizationMemberships)
            .set({ role: "instructor" })
            .where(eq(organizationMemberships.userId, approver.userId));
          expect((await map("reject", 0)).status).toBe(200);
          expect((await publicationReview(ctx, exam)).status).toBe("required");
          expect((await call("round", { signature, ...setup })).reason).toBe("stale");
          const next = (await call("read")).view!;
          expect(scopes(next.form)).toHaveLength(2);
          expect((await call("round", { signature: next.signature, ...setup })).status).toBe(200);
          const carried = (await call("read", {}, judge)).view!.book.rounds[0].ratings[
            judge.userId
          ];
          expect(Object.keys(carried).sort()).toEqual(
            form.slots
              .slice(1)
              .map((s) => s.id)
              .sort(),
          );
          expect(carried[form.slots[1].id].value).toBe(50);
        },
        undefined,
        { 1: 2 },
      );
    } finally {
      await cleanup();
    }
  }));
