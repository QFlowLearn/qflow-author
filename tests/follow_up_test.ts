import { publishPilot } from "./helpers/pilot_delivery.ts";
import { addEnrichmentQuestions } from "./helpers/enrichment_workspace.ts";
import { test, expect, afterAll } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { shutdownDb } from "../lib/db.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { standardWorkspace } from "../lib/services/passing_standard.ts";
import { publicationReview, bindSignedExport } from "../lib/services/exam_review_publication.ts";
import { handoff, overlap, activity } from "../lib/follow_up.ts";
afterAll(() => shutdownDb());
const task = {
  title: "Isolation demonstration",
  why: "Practise isolation",
  action: "Show the procedure",
  contact: "Lab staff",
  resource: "https://example.org/guide",
  verifier: "Supervisor",
  criteria: "Observe both switches",
  retry: "Book another slot",
  days: 7,
  review: "Independent open resource checked",
};
test(
  "independent approval binds the exact activity to the receipt and keeps learner and staff copy out of the exam",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const { accounts, cleanup } = await facultyAccounts(ctx);
      let exam = "",
        signature = "";
      const call = (action: string, data: object = {}, actor = ctx) =>
        standardWorkspace(actor, { exam, action, signature, ...data });
      async function approve(followUp: typeof task) {
        const proposed = await call("propose", {
          rules: [{ scope: "overall", unit: "percent", value: "70", followUp }],
          approver: accounts[0].userId,
          reason: "Safety",
        });
        const args = { proposedAt: proposed.view?.book.proposal?.at };
        expect((await call("approve", args)).status).toBe(409);
        const result = await call("approve", args, accounts[0]);
        if (!result.view) throw Error(JSON.stringify(result));
        return result.view.book.history.at(-1)!;
      }
      try {
        await withPublishedExam(
          ctx,
          2,
          async ({ receipt, built, exam: record }) => {
            const xml = Object.values(unzipSync(built.artifact.bytes))
              .map((v) => strFromU8(v))
              .join("");
            for (const text of Object.values(task))
              if (typeof text === "string") expect(xml).not.toContain(text);
            const current = (await call("read")).view!.book.history.at(-1)!;
            expect(receipt.packageDiagnosticCodes).toContain(
              "qflow.export.follow_up_requires_deliver." + current.edition,
            );
            expect(handoff(current)?.tasks[0].activity.criteria).toBe(task.criteria);
            expect(JSON.stringify(handoff(current))).not.toContain(task.review);
            expect((await call("privateNote", { note: "Call on Monday" })).view?.book.active).toBe(
              current.edition,
            );
            expect(
              await bindSignedExport(ctx, await publicationReview(ctx, record), receipt.receiptId),
            ).toBe(true);
            const next = await approve({ ...task, action: "Show both procedures" });
            expect(next.edition).not.toBe(current.edition);
            expect(
              await bindSignedExport(ctx, await publicationReview(ctx, record), receipt.receiptId),
            ).toBe(false);
          },
          async (record) => {
            exam = record.id;
            const initial = (await call("read")).view!;
            signature = initial.signature;
            for (const patch of [
              { review: " " },
              { resource: "javascript:alert(1)" },
              { resource: "https://example.org/api/items/1" },
              { days: 0 },
              { check: "unknown" },
            ])
              expect(activity({ ...task, ...patch }, initial.form, [])).toBeNull();
            const slot = initial.form.slots[0];
            expect(
              overlap(initial.form, {
                ...initial.form,
                slots: [{ ...slot, revisionId: "changed" }],
              }),
            ).toContain("Another revision of the same question");
            const exhibit = {
              id: "shared",
              revision: 1,
              label: "Ledger",
              kind: "text" as const,
              text: "Private ledger 149",
              src: "",
            };
            const source = { ...initial.form, slots: [{ ...slot, stimuli: [exhibit] }] };
            const check = {
              ...initial.form,
              id: "check",
              slots: [
                {
                  ...slot,
                  itemId: "unrelated",
                  stimuli: [{ ...exhibit, revision: 2, text: "New figures" }],
                },
              ],
            };
            expect(overlap(source, check)).toEqual(["Shared exhibit"]);
            expect(activity({ ...task, action: exhibit.text }, source, [])).toBeNull();
            expect(
              activity({ ...task, check: "v1" }, source, [
                { version: "v1", title: "Check", exam: check.id, edition: "e1", form: check },
              ]),
            ).toBeNull();
            await approve(task);
          },
        );
      } finally {
        await cleanup();
      }
    }),
  30000,
);

test(
  "only a published independent terminal assessment is eligible for reassessment",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const { accounts, cleanup } = await facultyAccounts(ctx);
      let approvedPlan: ReturnType<typeof handoff>;
      async function sample() {
        if (process.env["QFLOW_HARBOR_TEST_PILOT"] !== "1") return;
        return {
          ids: [...(await addEnrichmentQuestions(ctx, 2, undefined, { distinctContent: true }))],
          handoff: (request: Parameters<typeof publishPilot>[0], bytes: Uint8Array) =>
            publishPilot({ ...request, followUp: approvedPlan }, bytes),
        };
      }
      async function sign(record: { id: string }, useCheck: boolean) {
        const exam = record.id;
        const view = (await standardWorkspace(ctx, { action: "read", exam })).view!;
        const { signature, checks } = view;
        const linked = checks?.[0];
        if (useCheck) {
          expect(linked?.conflicts).toEqual([]);
          expect(linked).not.toHaveProperty("form");
        }
        const rule = { scope: "overall", unit: "points", value: "1" };
        const propose = (followUp?: object) =>
          standardWorkspace(ctx, {
            action: "propose",
            exam,
            signature,
            rules: [{ ...rule, followUp }],
            approver: accounts[0].userId,
            reason: "Confirm",
          });
        if (useCheck) {
          expect((await propose({ ...task, action: view.form.slots[0].title })).reason).toBe(
            "followUp",
          );
          expect((await propose({ ...task, check: exam })).reason).toBe("followUp");
        }
        const proposal = await propose(useCheck ? { ...task, check: linked!.version } : undefined);
        const approved = await standardWorkspace(accounts[0], {
          action: "approve",
          exam,
          signature,
          proposedAt: proposal.view?.book.proposal?.at,
        });
        expect(approved.status).toBe(200);
        approvedPlan = handoff(approved.view!.book.history[0]);
      }
      try {
        await withPublishedExam(
          ctx,
          2,
          async ({ exam: check, source }) => {
            await withPublishedExam(
              ctx,
              2,
              async ({ exam }) => {
                const view = (await standardWorkspace(ctx, { exam: exam.id, action: "read" }))
                  .view!;
                expect(view.book.history[0].rules[0].followUp?.check).toBe(source.version);
                expect((await publicationReview(ctx, exam)).status).not.toBe("required");
                const reverse = (await standardWorkspace(ctx, { action: "read", exam: check.id }))
                  .view!;
                expect(reverse.checks).toEqual([]);
              },
              (r) => sign(r, true),
              undefined,
              await sample(),
            );
          },
          (r) => sign(r, false),
          undefined,
          await sample(),
        );
      } finally {
        await cleanup();
      }
    }),
  30000,
);
