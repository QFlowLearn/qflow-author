import { extractText } from "unpdf";
import { readFile } from "node:fs/promises";
import { test, expect } from "vitest";
import { shutdownDb } from "../lib/db.ts";
import { createSession } from "../lib/services/auth_sessions.ts";
import { saveUserSettings } from "../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../lib/settings.ts";
import { openLocalAppBrowser } from "../tools/local_app_browser.ts";
import { builtWorkerBrowserEnvironment } from "./helpers/built_worker_environment.ts";
import { requireQaDatabaseUrl } from "./helpers/qa_database.ts";
import { withRequestExam } from "./helpers/request_exam.ts";

test(
  "keyboard passing standard proposal, independent signature and printable faculty copy",
  {
    skip: process.env.QFLOW_BROWSER_TESTS !== "1",
    timeout: 90000,
  },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    try {
      await withRequestExam(async (ctx, actors, exam) => {
        await saveUserSettings(ctx.userId, createInitialUserSettings("en-US"));
        const app = await openLocalAppBrowser({
          endpoint: {
            _tag: "ManagedLocalApp",
            isolation: "fixture",
            portRange: { first: 5640, lastExclusive: 5650 },
            environment: { ...builtWorkerBrowserEnvironment, DATABASE_URL: databaseUrl },
          },
          headless: true,
        });
        try {
          const session = await app.newContext({ authSession: await createSession(ctx) });
          const page = await session.newPage();
          await page.setViewportSize({ width: 390, height: 844 });
          page.setDefaultTimeout(6000);
          const press = (name: string) =>
            page.getByRole("button", { name, exact: true }).first().press("Enter");
          await page.goto(app.baseUrl + "/assessments");
          await page.getByRole("link", { name: "Question bank", exact: true }).first().waitFor();
          const firstRow = page.locator("tbody tr").first();
          await firstRow.waitFor();
          expect((await firstRow.boundingBox())?.y).toBeLessThan(700);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(390);
          await page.locator('input[name="q"]').fill("Systems II");
          await page.getByLabel("Sort by").selectOption("title");
          await Promise.all([page.waitForURL(/sort=title/), press("Apply")]);
          await firstRow.getByRole("link", { name: "Systems II", exact: true }).waitFor();
          const url = app.baseUrl + "/items/standard?exam=" + exam;
          await page.goto(url);
          const follow = page.getByRole("checkbox", { name: "Follow-up", exact: true }).first();
          await follow.press("Space");
          await page.getByLabel("Student title").first().fill("Practice exercise");
          await page
            .getByLabel("Faculty verification criteria")
            .first()
            .fill("Explain the process");
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(390);
          await follow.press("Space");
          await page.getByLabel("Minimum · Overall").fill("70,5");
          await page.getByLabel("Approver").selectOption(actors[0].userId);
          await page.getByLabel("Rationale").fill("Department policy");
          await press("Submit for approval");
          await page.getByText("Saved", { exact: true }).waitFor();
          const other = await app.newContext({ authSession: await createSession(actors[0]) });
          const reviewer = await other.newPage();
          reviewer.setDefaultTimeout(6000);
          await reviewer.setViewportSize({ width: 360, height: 800 });
          await reviewer.goto(url);
          await reviewer.getByRole("button", { name: "Approve standard" }).press("Enter");
          await reviewer.getByRole("button", { name: "Print or save PDF" }).waitFor();
          const sheet = reviewer.locator(".standard-sheet");
          expect(await sheet.innerText()).toContain("70.5%");
          expect(
            await reviewer.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(360);
          const pdf = await reviewer.pdf();
          const print = await extractText(new Uint8Array(pdf), { mergePages: true });
          expect(print.totalPages).toBeGreaterThan(1);
          expect(print.text).toContain("Department policy");
          expect(print.text).toContain("Cell question 96");
          expect(print.text).not.toContain("Submit for approval");
          const download = reviewer.waitForEvent("download");
          await reviewer.getByRole("button", { name: "CSV" }).press("Enter");
          const csv = await readFile(await (await download).path(), "utf8");
          expect(csv.trim().split("\r\n")).toHaveLength(98);
          expect(csv).toContain("70.5%");
          await page.reload();
          await page.locator("summary").filter({ hasText: "Faculty panel" }).first().press("Enter");
          await page.getByLabel("Minimally competent student").fill("Can interpret a graph");
          await page.getByLabel("Calibration example outside the exam").fill("Read the axes");
          await page.getByRole("checkbox", { name: "Dr Chen" }).press("Space");
          await press("Open independent round");
          await page.getByRole("button", { name: "Close round" }).waitFor();
          await reviewer.reload();
          await reviewer.getByLabel(/How many of 100/).fill("0");
          await reviewer.getByLabel("Show answer and rationale").press("Space");
          await reviewer.getByRole("button", { name: "Save judgment" }).press("Enter");
          await reviewer.getByText("Saved", { exact: true }).waitFor();
          await reviewer.reload();
          expect(await reviewer.getByLabel(/How many of 100/).inputValue()).toBe("0");
        } finally {
          await app.close();
        }
      });
    } finally {
      await shutdownDb();
    }
  },
);
