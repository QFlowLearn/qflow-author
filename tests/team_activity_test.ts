import { test, expect, afterAll } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { shutdownDb, db } from "../lib/db.ts";
import { teamRules, teamEdition } from "../lib/services/team_rules.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { addEnrichmentQuestions, withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { makeHttpRequest } from "./helpers/http_route.ts";
import { renderPage } from "./helpers/render_page.tsx";
import { saveAssessmentArrangementFixture } from "./helpers/assessment_arrangement.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";
import { loadAssessmentItemExports } from "../lib/export/assessment_loader.ts";
import { toAssessmentExportSelectionDocument } from "../lib/export/assessment.ts";
import { teamPage } from "../lib/http/routes/bank_pages/teams.tsx";
afterAll(() => shutdownDb());
test("decreasing schedule and optional weighting", () => {
  for (const attempts of ["", "1,2", "3,3", "4,0", "4.5", "6,5,4,3,2,1"])
    expect(() => teamRules(attempts, "60", true, false)).toThrow();
  for (const weight of ["0", "100", "-1", "fifty"])
    expect(() => teamRules("4,2,1", weight, false, false)).toThrow();
  expect(teamRules("4,2,1", "", false, false).individual).toBeNull();
});
test(
  "preview and approve the saved ten questions and bind the schedule once to the real export",
  () =>
    withEnrichmentWorkspace(async (ctx) => {
      const ids = await addEnrichmentQuestions(ctx, 10, db, {
        distinctContent: true,
        fourChoices: true,
      });
      await withPublishedExam(
        ctx,
        10,
        async ({ built, receipt, exam }) => {
          const xml = Object.values(unzipSync(built.artifact.bytes))
            .map((b) => strFromU8(b))
            .join("");
          expect(xml.match(/qflow-teams:/g)).toHaveLength(1);
          expect(receipt.packageDiagnosticCodes).toContain(
            "qflow.export.teams_requires_deliver." +
              (await teamEdition(db, ctx.tenantId, exam.id))!.id,
          );
          const parts = exam.parts.map((p) => ({ ...p, placements: [...p.placements].reverse() }));
          await saveAssessmentArrangementFixture(ctx, exam.id, parts);
          const changed = await getAssessment(ctx, exam.id);
          const revised = await loadAssessmentItemExports(
            db,
            ctx,
            toAssessmentExportSelectionDocument(changed!),
          );
          expect(revised.programWarnings).toContain("qflow.export.teams_review");
          expect(Object.values(revised.itemsXml).join("")).not.toContain("qflow-teams:");
        },
        async (exam) => {
          const post = (action: string, signature = "", credit = "4,2,1") =>
            teamPage.handle(
              makeHttpRequest(
                new Request("http://local/items/teams?exam=" + exam.id, {
                  method: "POST",
                  body: new URLSearchParams({
                    action,
                    credit,
                    individual: "60",
                    feedback: "on",
                    signature,
                  }),
                }),
                { auth: ctx, render: (node) => new Response(renderPage(node)) },
              ),
            );
          const preview = await (await post("preview")).text();
          expect(preview).toContain("Approve both phases");
          expect(preview).toContain("76%");
          expect(preview).toContain("Nucleus");
          expect(preview).not.toContain("qti-correct-response");
          const signature = preview.match(/name="signature" value="([a-f0-9]+)"/)?.[1];
          expect(signature).toBeTruthy();
          await post("approve", "wrong");
          await post("approve", signature, "3,2,1");
          expect(await teamEdition(db, ctx.tenantId, exam.id)).toBeNull();
          expect((await post("approve", signature)).status).toBe(303);
        },
        undefined,
        { ids: [...ids] },
      );
    }),
  30000,
);

test("a weighted question explains the fixed-form limit and exports without a team marker", () =>
  withEnrichmentWorkspace(async (ctx) => {
    await withPublishedExam(
      ctx,
      2,
      async ({ built, receipt, exam }) => {
        expect(await teamEdition(db, ctx.tenantId, exam.id)).toBeNull();
        expect(receipt.packageDiagnosticCodes.some((code) => code.includes("teams_"))).toBe(false);
        expect(
          Object.values(unzipSync(built.artifact.bytes))
            .map((b) => strFromU8(b))
            .join(""),
        ).not.toContain("qflow-teams:");
      },
      async (exam) => {
        const response = await teamPage.handle(
          makeHttpRequest(new Request("http://local/items/teams?exam=" + exam.id), {
            auth: ctx,
            render: (node) => new Response(renderPage(node)),
          }),
        );
        const text = await response.text();
        expect(text).toContain("one-point");
        expect(text).not.toContain("Approve both phases");
      },
      { 1: 2, 2: 1 },
    );
  }));
