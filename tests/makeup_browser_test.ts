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
  "makeup exam replaces 98 of 100 questions, resumes, prints and finishes without editing A",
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
        let makeupId = "";
        try {
          const partId = (await getAssessment(ctx, exam.id))?.parts[0].id;
          if (!partId) expect.unreachable();
          const ids = await addEnrichmentQuestions(ctx, 200, db, { distinctContent: true });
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
            .flatMap((o, i) => Array.from({ length: [25, 20, 20, 15, 20][i] }, () => o.id))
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
          const page = await context.newPage();
          page.setDefaultTimeout(12000);
          const button = (name: string) => page.getByRole("button", { name, exact: true });
          const dialog = page.getByRole("dialog", { name: "Makeup exam" });
          const stats = (n: number) =>
            dialog.getByText(new RegExp("100 questions · 100 points · " + n + " shared ·"));
          await page.goto(app.baseUrl + "/assessments/" + exam.id + "?tool=assessment-plan");
          await button("Makeup exam").press("Enter");
          await button("Create makeup exam").waitFor();
          await page.keyboard.press("Escape");
          await button("Makeup exam").press("Enter");
          await dialog.getByLabel("New exam title").fill("Friday form B");
          await button("Create makeup exam").press("Enter");
          await page.waitForURL(/#makeup$/);
          makeupId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
          await stats(100).waitFor();
          const read = async () => (await getAssessment(ctx, makeupId))?.parts[0].placements;
          const start = await read();
          expect(start?.map((p) => p.id)).not.toEqual(rows.map((p) => p.id));
          const review = async (title: string, count: number, omit: number[] = []) => {
            await dialog
              .getByRole("button", { name: new RegExp("^" + title + " ·") })
              .press("Enter");
            for (const n of omit)
              await dialog
                .getByRole("checkbox", { name: new RegExp("^#" + n + " ") })
                .press("Space");
            await dialog.getByRole("button", { name: "Find bank questions" }).press("Enter");
            await dialog
              .getByText(
                count +
                  " of " +
                  count +
                  (count === 1 ? " replacement proposed." : " replacements proposed."),
                { exact: false },
              )
              .waitFor();
          };
          const apply = async (count: number, remaining: number) => {
            const save = button("Apply replacements (" + count + ")");
            expect(await save.isDisabled()).toBe(true);
            await dialog.getByRole("checkbox", { name: /I reviewed/ }).press("Space");
            await save.press("Enter");
            await dialog.getByRole("button", { name: "Print comparison" }).waitFor();
            await stats(remaining).waitFor();
          };
          await review("Cardiovascular", 25);
          await dialog.getByRole("button", { name: "Preview #1", exact: true }).press("Enter");
          await dialog.getByText("Nucleus", { exact: true }).nth(1).waitFor();
          const revision = dialog.getByRole("combobox", {
            name: "Replacement for question 1",
            exact: true,
          });
          const originalSuggestion = await revision.inputValue();
          await revision.selectOption({ index: 2 });
          expect(await revision.inputValue()).not.toBe(originalSuggestion);
          await revision.selectOption("");
          await dialog.getByText(/24 of 25 replacements proposed/).waitFor();
          await button("Back to comparison").press("Enter");
          expect(await read()).toEqual(start);
          let remaining = 100;
          for (const o of outcomes) {
            const omit = o.title === "Respiratory" ? [32, 38] : [];
            const count = o.weight - omit.length;
            await review(o.title, count, omit);
            remaining -= count;
            await apply(count, remaining);
          }
          await page.reload();
          await stats(2).waitFor();
          const two = await read();
          expect(
            two?.filter((p, i) => "itemId" in p && p.itemId === ids[i]).map((p) => p.id),
          ).toEqual([start?.[31].id, start?.[37].id]);
          const popup = page.waitForEvent("popup");
          await button("Print comparison").click();
          const print = await popup;
          await print.getByText("Friday form B", { exact: true }).waitFor();
          const text = await print.locator("body").innerText();
          expect(text).toContain("Friday form B");
          expect(text).toContain("#32");
          expect(text).not.toMatch(/Nucleus|DNA|Cell question/);
          await print.close();
          await review("Respiratory", 1, [38]);
          await apply(1, 1);
          expect(await dialog.locator("[data-focus]:focus").innerText()).toContain("#38");
          await page.reload();
          await stats(1).waitFor();
          await dialog.getByRole("button", { name: "Approve exception" }).press("Enter");
          expect(await button("Save decision").isDisabled()).toBe(true);
          await dialog.getByLabel("Reason for decision").fill("Common clinical anchor");
          await button("Save decision").press("Enter");
          await dialog.getByText(/1 shared · 1 approved exception/).waitFor();
          await page.reload();
          await dialog.getByText(/Approved exception · Common clinical anchor/).waitFor();
          await review("Respiratory", 1, [38]);
          await apply(1, 0);
          await page.reload();
          await stats(0).waitFor();
          const final = await read();
          expect(final).toHaveLength(100);
          expect(new Set(final?.map((p) => ("itemId" in p ? p.itemId : "")))).toEqual(
            new Set(ids.slice(100)),
          );
          final?.forEach((p, i) =>
            expect(p).toMatchObject({
              id: start?.[i].id,
              fixed: true,
              blueprintTargetId: rows[i].blueprintTargetId,
              snapshotRev: 1,
            }),
          );
          expect(await bank()).toEqual(original);
          expect(
            (await getAssessment(ctx, exam.id))?.parts[0].placements.map((p) =>
              "itemId" in p ? p.itemId : "",
            ),
          ).toEqual(ids.slice(0, 100));
        } finally {
          await context.close();
          await db.delete(authSessions).where(eq(authSessions.userId, ctx.userId));
          if (makeupId) await deleteAssessment(ctx, makeupId);
          await deleteAssessment(ctx, exam.id);
        }
      });
    } finally {
      await app.close();
      await shutdownDb();
    }
  },
);
