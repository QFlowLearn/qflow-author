import { test, expect } from "vitest";
import { shutdownDb } from "../lib/db.ts";
import { createSession } from "../lib/services/auth_sessions.ts";
import { saveUserSettings } from "../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../lib/settings.ts";
import { openLocalAppBrowser } from "../tools/local_app_browser.ts";
import { builtWorkerBrowserEnvironment } from "./helpers/built_worker_environment.ts";
import { requireQaDatabaseUrl } from "./helpers/qa_database.ts";
import { withRequestExam } from "./helpers/request_exam.ts";
import type { Page } from "playwright";

test(
  "keyboard review closes a gap and preserves committee figures in print and CSV",
  {
    skip: process.env.QFLOW_BROWSER_TESTS !== "1",
    timeout: 90000,
  },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    try {
      await withRequestExam(async (ctx, [writer, other, reviewer], exam) => {
        await saveUserSettings(ctx.userId, createInitialUserSettings("en-US"));
        const app = await openLocalAppBrowser({
          endpoint: {
            _tag: "ManagedLocalApp",
            isolation: "fixture",
            portRange: { first: 5620, lastExclusive: 5630 },
            environment: { ...builtWorkerBrowserEnvironment, DATABASE_URL: databaseUrl },
          },
          headless: true,
        });
        try {
          const pages: Page[] = [];
          for (const actor of [ctx, writer, reviewer, other]) {
            const session = await app.newContext({ authSession: await createSession(actor) });
            const page = await session.newPage();
            page.setDefaultTimeout(12000);
            pages.push(page);
          }
          const [director, instructor, reviewerPage, outsider] = pages;
          const click = (p: Page, name: string) =>
            p.getByRole("button", { name, exact: true }).press("Enter");
          await director.goto(app.baseUrl + "/items/programs?exam=" + exam);
          const field = (name: string) => director.getByLabel(name, { exact: true });
          const summary = (name: string) =>
            director.locator("summary").filter({ hasText: name }).press("Enter");
          await summary("New framework edition");
          await field("Program").last().fill("Medicine");
          await field("Academic period").fill("Fall");
          await field("Provider ID").fill("medicine");
          await field("Edition").fill("2027");
          await field("CSV").fill(
            "id,code,title,description,parent,uri,status\nD,DATA-04,Interpret results,,,,active",
          );
          await click(director, "Preview changes");
          await click(director, "Create edition");
          await director.getByRole("status").filter({ hasText: "Updated" }).waitFor();
          await field("Course").fill("Renal");
          await field("Exam family").fill("Final");
          await director.getByRole("combobox", { name: "Instructor" }).selectOption(writer.userId);
          await click(director, "Save course form");
          await summary("Minimums and follow-up");
          await field("Distinct questions").fill("1");
          await click(director, "Save requirements");
          await director
            .getByText(/Below target/)
            .first()
            .waitFor();
          await field("Search objectives").fill("DATA");
          await director
            .getByRole("button", { name: "DATA-04 · Interpret results" })
            .press("Enter");
          await director.locator("h2:focus").waitFor();
          await field("#1 r1").press("Space");
          await field("Reason").fill("Faculty-only explanation");
          await click(director, "Apply decision");
          await director
            .getByText(/1 \/ 1 Distinct questions/)
            .first()
            .waitFor();
          expect(await field("Search objectives").inputValue()).toBe("DATA");
          const validation = await director.request.get(
            app.baseUrl +
              "/api/assessments/" +
              exam +
              "/validate?target=canvas-classic&scoring=manual-accepted&interaction=fallback-accepted",
          );
          expect(validation.status()).toBe(200);
          const { preflight } = await validation.json();
          expect(preflight.packageDiagnosticCodes).toContainEqual(
            expect.stringContaining("program_mapping_unverified"),
          );
          const link =
            app.baseUrl +
            "/api/items/programs/companion?exam=" +
            exam +
            "&revision=" +
            preflight.canonicalRevisionId;
          for (const page of [director, instructor]) {
            const mapping = await page.request.get(link);
            expect(mapping.status()).toBe(200);
            const text = await mapping.text();
            expect(text).toContain('"medicine","D","2027"');
            expect(text).not.toMatch(/Faculty-only|Cell question/);
          }
          for (const page of [reviewerPage, outsider])
            expect((await page.request.get(link)).status()).toBe(403);
          expect((await director.request.get(link + "stale")).status()).toBe(409);
          await click(director, "Save committee packet");
          await summary("Committee packets");
          await director.getByRole("button", { name: /Saved draft ·/ }).press("Enter");
          await director.getByRole("button", { name: "Print packet" }).waitFor();
          const download = director.waitForEvent("download");
          await click(director, "CSV");
          const stream = await (await download).createReadStream();
          let csv = "";
          for await (const chunk of stream) csv += String(chunk);
          expect(csv).toContain("1 / 1 Distinct questions");
          expect(csv).not.toContain("Faculty-only");
          const printed = director.waitForEvent("popup");
          await click(director, "Print packet");
          const packet = await printed;
          await packet
            .getByText(/1 \/ 1 Distinct questions/)
            .first()
            .waitFor();
          expect(await packet.locator("body").innerText()).not.toContain("Faculty-only");
          await packet.close();
        } finally {
          await app.close();
        }
      });
    } finally {
      await shutdownDb();
    }
  },
);
