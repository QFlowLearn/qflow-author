import { saveUserSettings } from "../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../lib/settings.ts";
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { authSessions, assessmentPlacements, questionRevisions } from "../lib/db/schema.ts";
import { createSession } from "../lib/services/auth_sessions.ts";
import { updateAssessmentBlueprint } from "../lib/services/assessment_structure.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";
import { parseAssessmentBlueprint } from "../lib/assessment_blueprint.ts";
import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";
import { addEnrichmentQuestions, withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { builtWorkerBrowserEnvironment } from "./helpers/built_worker_environment.ts";
import { requireQaDatabaseUrl } from "./helpers/qa_database.ts";
import { openLocalAppBrowser } from "../tools/local_app_browser.ts";

test(
  "balance a 100-question exam through the builder and reload each confirmed revision",
  { skip: process.env.QFLOW_BROWSER_TESTS !== "1" },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    const app = await openLocalAppBrowser({
      endpoint: {
        _tag: "ManagedLocalApp",
        portRange: { first: 5460, lastExclusive: 5470 },
        environment: { ...builtWorkerBrowserEnvironment, DATABASE_URL: databaseUrl },
      },
      headless: true,
    });
    try {
      await withEnrichmentWorkspace(async (ctx) => {
        await saveUserSettings(ctx.userId, createInitialUserSettings("en-US"));
        const exam = await createAssessmentDraft(ctx, {
          title: "Respiratory block",
          targetCount: 100,
        });
        const context = await app.newContext({ authSession: await createSession(ctx) });
        try {
          const partId = (await getAssessment(ctx, exam.id))?.parts[0].id;
          if (!partId) expect.unreachable();
          const ids = await addEnrichmentQuestions(ctx, 102, db, { distinctContent: true });
          const outcomes = [
            "Cardiovascular",
            "Respiratory",
            "Neurology",
            "Renal",
            "Endocrinology",
          ].map((title, i) => ({
            title,
            id: title.toLowerCase(),
            weight: [25, 20, 20, 15, 20][i],
          }));
          await updateAssessmentBlueprint(
            ctx,
            exam.id,
            parseAssessmentBlueprint({
              _tag: "Defined",
              version: 1,
              outcomes,
              targets: outcomes.map((o) => ({
                id: o.id,
                outcomeId: o.id,
                count: o.weight,
                questionType: "single_select",
                difficulty: "medium",
                cognitiveDemand: "apply",
              })),
            }),
          );
          const rows = outcomes
            .flatMap((o, i) => Array.from({ length: [25, 18, 20, 17, 20][i] }, () => o.id))
            .map((target, i) => ({
              id: crypto.randomUUID(),
              assessmentPartId: partId,
              questionId: ids[i],
              position: i + 1,
              blueprintTargetId: target,
              fixed: true,
              pinnedRevision: 1,
            }));
          await db.insert(assessmentPlacements).values(rows);
          const bank = () =>
            db
              .select()
              .from(questionRevisions)
              .where(eq(questionRevisions.tenantId, ctx.tenantId))
              .orderBy(questionRevisions.id);
          const original = await bank();
          await withEnrichmentWorkspace(async (foreign) => {
            const [foreignId] = await addEnrichmentQuestions(foreign, 1);
            const preview = await context.request.get(
              app.baseUrl + "/api/items/" + foreignId + "/preview?revision=1",
            );
            expect(preview.status()).toBe(404);
          });
          const page = await context.newPage();
          page.setDefaultTimeout(10000);
          await page.goto(app.baseUrl + "/assessments/" + exam.id + "?tool=assessment-plan");
          const find = page.getByRole("button", { name: /Find bank questions.*Respiratory/ });
          const dialog = page.getByRole("dialog", { name: /Respiratory/ });
          const plan = page.locator("#assessment-plan");
          const respiratory = plan
            .getByRole("listitem")
            .filter({ has: page.getByText("Respiratory", { exact: true }) });
          await respiratory.getByText("Matching questions (18)").press("Enter");
          expect(await respiratory.getByRole("listitem").count()).toBe(18);
          await find.press("Enter");
          await dialog.getByText("Already on this exam").waitFor();
          await dialog.getByRole("searchbox").fill("zzzzzz");
          await dialog.getByRole("searchbox").press("Enter");
          await dialog.getByText(/No revisions found/).waitFor();
          await page.keyboard.press("Escape");
          const preview = async (index: number) => {
            await find.press("Enter");
            const search = dialog.getByRole("searchbox");
            await dialog
              .getByRole("button", { name: "Search", exact: true, disabled: false })
              .waitFor();
            await search.fill("Cell question " + index);
            await search.press("Enter");
            await dialog.getByText(/Review required/).waitFor();
            await dialog
              .getByRole("listitem")
              .filter({ hasText: "Cell question " + index + " " })
              .getByRole("button", { name: "Preview" })
              .click();
            await dialog.getByText("Nucleus", { exact: true }).last().waitFor();
            const select = dialog.getByRole("combobox", { name: /Choose where/ });
            await select.selectOption({ index: 1 });
            await dialog.getByText(/Total points · 100 → 100/).waitFor();
          };
          await preview(100);
          await page.keyboard.press("Escape");
          expect(await find.evaluate((el) => el === document.activeElement)).toBe(true);
          const read = () =>
            db
              .select()
              .from(assessmentPlacements)
              .where(eq(assessmentPlacements.assessmentPartId, partId))
              .orderBy(assessmentPlacements.position);
          expect((await read()).map((r) => r.questionId)).toEqual(ids.slice(0, 100));
          for (const index of [100, 101]) {
            await preview(index);
            await dialog.getByRole("checkbox", { name: /I confirm/ }).check();
            await dialog.getByRole("button", { name: "Replace question" }).click();
            await dialog.waitFor({ state: "hidden" });
            expect(await respiratory.evaluate((el) => el === document.activeElement)).toBe(true);
            const check = async () => {
              await respiratory
                .getByText((index === 100 ? 19 : 20) + " of 20 covered", { exact: true })
                .waitFor();
              await plan
                .getByText((index === 100 ? 16 : 15) + " of 15 covered", { exact: true })
                .waitFor();
            };
            await check();
            await page.reload();
            await check();
          }
          expect(await find.count()).toBe(0);
          const saved = await read();
          expect(saved).toHaveLength(100);
          for (const [i, row] of rows.entries()) {
            expect(saved[i]).toMatchObject(
              i === 63 || i === 64
                ? {
                    ...row,
                    questionId: i === 63 ? ids[100] : ids[101],
                    blueprintTargetId: "respiratory",
                  }
                : row,
            );
          }
          expect(await bank()).toEqual(original);

          // A separate draft has no surplus. An insertion is still useful with a gap remaining.
          const insertion = await createAssessmentDraft(ctx, {
            title: "Partial coverage",
            blueprint: (await getAssessment(ctx, exam.id))?.blueprint,
          });
          try {
            await page.goto(app.baseUrl + "/assessments/" + insertion.id + "?tool=assessment-plan");
            await find.press("Enter");
            await dialog.getByText(/Review required/).waitFor();
            await dialog.getByRole("button", { name: "Preview" }).first().press("Enter");
            const destination = dialog.getByRole("combobox", { name: /Choose where/ });
            await dialog.getByText("Nucleus", { exact: true }).last().waitFor();
            await destination.press("a");
            expect(await destination.inputValue()).toBe("0");
            await dialog.getByText("Total points · 0 → 1").waitFor();
            await dialog.getByRole("checkbox", { name: /I confirm/ }).press("Space");
            await dialog
              .getByRole("button", { name: "Add question", disabled: false })
              .press("Enter");
            await respiratory.getByText("1 of 20 covered").waitFor();
            await page.reload();
            await respiratory.getByText("Still needed · 19").waitFor();
            expect((await getAssessment(ctx, insertion.id))?.parts[0].placements).toHaveLength(1);
          } finally {
            await deleteAssessment(ctx, insertion.id);
          }
        } finally {
          await context.close();
          await db.delete(authSessions).where(eq(authSessions.userId, ctx.userId));
          await deleteAssessment(ctx, exam.id);
        }
      });
    } finally {
      await app.close();
      await shutdownDb();
    }
  },
);
