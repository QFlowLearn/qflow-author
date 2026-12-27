import { saveUserSettings } from "../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../lib/settings.ts";
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { db, shutdownDb } from "../lib/db.ts";
import { assessmentPlacements, assessmentParts } from "../lib/db/schema.ts";
import { createSession } from "../lib/services/auth_sessions.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { saveAssessmentQuestion } from "../lib/services/assessment_question_authoring.ts";
import { newAuthoringItemLanguage } from "../lib/types/item_language.ts";
import { getAssessment } from "../lib/services/assessment_records.ts";

import { createAssessmentDraft, deleteAssessment } from "./assessment_fixture.ts";
import { addEnrichmentQuestions, withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { builtWorkerBrowserEnvironment } from "./helpers/built_worker_environment.ts";
import { requireQaDatabaseUrl } from "./helpers/qa_database.ts";
import { openLocalAppBrowser } from "../tools/local_app_browser.ts";

test(
  "faculty review 100 questions through authenticated queues, resolve changes and sign the exact form",
  { timeout: 150000, skip: process.env.QFLOW_BROWSER_TESTS !== "1" },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    const app = await openLocalAppBrowser({
      endpoint: {
        _tag: "ManagedLocalApp",
        portRange: { first: 5480, lastExclusive: 5490 },
        environment: { ...builtWorkerBrowserEnvironment, DATABASE_URL: databaseUrl },
      },
      headless: true,
    });
    try {
      await withEnrichmentWorkspace(async (ctx) => {
        await saveUserSettings(ctx.userId, createInitialUserSettings("en-US"));
        const exam = await createAssessmentDraft(ctx, { title: "Systems II", targetCount: 100 });
        const { accounts, cleanup } = await facultyAccounts(ctx);
        const contexts = await Promise.all(
          [ctx, ...accounts].map(async (a) =>
            app.newContext({ authSession: await createSession(a) }),
          ),
        );
        try {
          const partId = (await getAssessment(ctx, exam.id))?.parts[0].id;
          if (!partId) expect.unreachable();
          const ids = await addEnrichmentQuestions(ctx, 101, db, { distinctContent: true });
          const rows = ids.slice(0, 100).map((questionId, n) => ({
            id: crypto.randomUUID(),
            assessmentPartId: partId,
            questionId,
            position: n + 1,
            pinnedRevision: 1,
          }));
          await db.insert(assessmentPlacements).values(rows);
          const time = (minutes: number) =>
            db
              .update(assessmentParts)
              .set({ options: { timeLimits: { maxTime: minutes * 60 } } })
              .where(eq(assessmentParts.id, partId));
          await time(120);
          async function revise(n: number, revision: number, key: string) {
            const row = rows[n - 1];
            const result = await saveAssessmentQuestion(ctx, exam.id, {
              _tag: "Revise",
              placementId: row.id,
              itemId: row.questionId,
              expectedParentRevision: revision,
              draft: {
                type: "single_select",
                title: "Corrected " + n,
                itemLanguage: newAuthoringItemLanguage(),
                bodyHtml: "<p>Revised case " + n + "</p>",
                choices: [
                  { id: "B", text: "Beta" },
                  { id: "C", text: "Gamma" },
                ],
                correctId: key,
                maximumScore: 1,
              },
            });
            if (!result.ok) expect.unreachable(JSON.stringify(result));
          }
          for (let rev = 1; rev < 4; rev++) await revise(38, rev, "C");
          const url = app.baseUrl + "/assessments/" + exam.id + "?tool=assessment-plan";
          const api = app.baseUrl + "/api/assessments/" + exam.id;
          const [director, chen, patel, reed] = await Promise.all(
            contexts.map(async (context) => {
              const page = await context.newPage();
              page.setDefaultTimeout(9000);
              const d = page.getByRole("dialog", { name: "Faculty review" });
              const button = (name: string) => d.getByRole("button", { name, exact: true });
              const queue = async () => {
                await page.goto(app.baseUrl + "/items/reviews");
                await page.getByRole("link", { name: /Systems II/ }).click();
                await d.getByText(/^Round \d/).waitFor();
              };
              const press = async (name: string) => {
                const response = page.waitForResponse((r) => r.url() === api + "/faculty-review");
                await expect.poll(() => button(name).isEnabled()).toBe(true);
                await button(name).press("Enter");
                expect((await response).status()).toBe(200);
                await d.locator("fieldset:not([disabled])").waitFor();
              };
              const choose = (n: number) =>
                d.getByRole("combobox", { name: "Scope" }).selectOption(rows[n - 1].id);
              const post = (data: object) =>
                page.request.post(api + "/faculty-review", {
                  data,
                  headers: { origin: app.baseUrl },
                });
              return { page, d, button, queue, press, choose, post };
            }),
          );
          const { page, d } = director;
          await page.goto(url);
          const openAccess = async (p: typeof page) => {
            await p.setViewportSize({ width: 320, height: 850 });
            await p
              .getByRole("button", { name: "Accessibility review", exact: true })
              .press("Enter");
            return p.getByRole("dialog", { name: "Accessibility review" });
          };
          const review = await openAccess(page);
          const note = review.getByLabel(/Private rationale/);
          await note.fill("Checked reading order");
          await review.getByRole("button", { name: "Request review" }).press("Enter");
          await review.getByRole("alert").waitFor();
          expect(await note.inputValue()).toBe("Checked reading order");
          await review.getByLabel("Independent reviewer").selectOption(accounts[0].userId);
          await review.getByRole("button", { name: "Request review" }).press("Enter");
          await review.getByText("Awaiting review", { exact: true }).first().waitFor();
          await review.getByRole("button", { name: "Student preview" }).press("Enter");
          expect(await review.innerHTML()).not.toContain("Checked reading order");
          await page.keyboard.press("Escape");
          await page.setViewportSize({ width: 1280, height: 900 });
          await chen.page.goto(url);
          const decision = await openAccess(chen.page);
          await decision.getByRole("checkbox", { name: /I checked/ }).press("Space");
          await decision.getByRole("button", { name: "Approve decision" }).press("Enter");
          await decision.getByText("Approved", { exact: true }).first().waitFor();
          await chen.page.keyboard.press("Escape");
          await chen.page.setViewportSize({ width: 1280, height: 900 });
          await page.getByRole("button", { name: "Faculty review", exact: true }).press("Enter");
          await d.getByLabel("Whole exam").selectOption(accounts[2].userId);
          await d.getByLabel("Final approver").selectOption(ctx.userId);
          await d.getByLabel("Due date").fill("2030-04-05");
          await d.getByRole("combobox", { name: "Scope" }).selectOption("range");
          for (const [n, range] of ["1–45", "46-100"].entries()) {
            await d.getByLabel("Content reviewer").selectOption(accounts[n].userId);
            await d.getByRole("textbox", { name: /Question numbers/ }).fill(range);
            await director.button("Add reviewer").press("Enter");
            if (!n) expect(await director.button("Start required review").isDisabled()).toBe(true);
          }
          await director.press("Start required review");
          async function blocked() {
            for (const target of ["delivery", "canvas"]) {
              const r = await page.request.post(api + "/publish/" + target, {
                headers: { origin: app.baseUrl, "idempotency-key": crypto.randomUUID() },
                data:
                  target === "delivery"
                    ? undefined
                    : {
                        connectionId: crypto.randomUUID(),
                        targetId: "canvas-classic",
                        destination: { type: "course", courseId: "17" },
                        preflightId: "a".repeat(64),
                        acknowledgement: null,
                        scoring: "automatic",
                        interaction: "preserve",
                      },
              });
              expect(await r.json()).toMatchObject({ error: "ExamReviewRequired" });
            }
          }
          await blocked();
          for (const [person, start, end] of [
            [chen, 1, 45],
            [patel, 46, 100],
          ] as const) {
            const slots = rows
              .filter(
                (r) =>
                  r.position >= start &&
                  r.position <= end &&
                  ![12, 38, 45, 72].includes(r.position),
              )
              .map((r) => r.id);
            expect((await person.post({ action: "accept", round: 1, slots })).status()).toBe(200);
            await person.queue();
            for (const n of start === 1 ? [12, 38] : [72]) {
              await person.d.getByRole("heading", { name: new RegExp("^#" + n + " ·") }).waitFor();
              if (n === 38) {
                await person.button("Show key and scoring").press("Enter");
                await person.d.getByText(/Gamma/).first().waitFor();
              }
              await person.d
                .getByLabel("Comment or reason for changes")
                .fill("Private finding " + n);
              await person.press("Request changes");
            }
          }
          await chen.queue();
          await chen.d.getByRole("heading", { name: /^#45 ·/ }).waitFor();
          await reed.queue();
          await reed.d.getByLabel(/Related questions/).fill("88,90");
          await reed.d.getByLabel(/Comment or reason/).fill("Clue in case 90");
          await reed.press("Request changes");
          await director.queue();
          await d
            .getByText(
              /Accepted 96\/100 · Changes requested 3 · Unreviewed 1 · Open exam concerns 1/,
            )
            .waitFor();
          await d.getByRole("textbox", { name: "Reply" }).fill("Revising the shared clue");
          await director.press("Reply");
          expect(await director.button("Accept resolution").count()).toBe(0);
          await revise(12, 1, "B");
          await revise(38, 4, "B");
          await revise(90, 1, "C");
          await db
            .update(assessmentPlacements)
            .set({ questionId: ids[100] })
            .where(eq(assessmentPlacements.id, rows[71].id));
          await director.queue();
          await director.button("Prepare next round").press("Enter");
          await d.getByText(/Approvals retained 95 · Questions to review 5/).waitFor();
          await director.press("Submit next round");
          for (const [person, questions] of [
            [chen, [45, 12, 38]],
            [patel, [90, 72]],
            [reed, [0]],
          ] as const) {
            await person.queue();
            for (const n of questions) {
              if (n) await person.choose(n);
              await person.d.locator("h3:focus").waitFor();
              if ([0, 12, 38, 72].includes(n)) {
                await person.press("Accept resolution");
                await person.d.locator("h3:focus").waitFor();
              }
              await person.press("Accept");
            }
          }
          await director.queue();
          await director.press("Sign off this form");
          await page.reload();
          await d.getByText(/^Signed ·/).waitFor();
          const popup = page.waitForEvent("popup");
          await director.button("Print faculty record").click();
          const print = await popup;
          await print.getByText(/Signed ·/).waitFor();
          const text = await print.locator("body").innerText();
          expect(text).toContain("Dr Chen");
          expect(text).toContain("Resolved");
          expect(text).not.toMatch(
            /Private finding|Gamma|Nucleus|Clue in case|Revised case|Cell question/,
          );
          await print.close();
          await time(105);
          await blocked();
          await director.queue();
          await d.getByText("Timing changed", { exact: false }).first().waitFor();
          await director.button("Prepare next round").press("Enter");
          await d.getByText(/Approvals retained 100 · Questions to review 0/).waitFor();
        } finally {
          for (const c of contexts) await c.close();
          await cleanup();
          await deleteAssessment(ctx, exam.id);
        }
      });
    } finally {
      await app.close();
      await shutdownDb();
    }
  },
);
