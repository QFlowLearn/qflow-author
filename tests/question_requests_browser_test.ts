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
  "a director issues a brief, a writer saves in the real editor, an independent reviewer approves and the director places the pinned revision",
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
            portRange: { first: 5520, lastExclusive: 5530 },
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
          const [director, author, reader, outsider] = pages;
          const click = (p: Page, name: string) =>
            p.getByRole("button", { name, exact: true }).press("Enter");
          const base = app.baseUrl + "/items/requests";
          await director.goto(app.baseUrl + "/assessments/" + exam + "?tool=assessment-plan");
          await director.getByRole("link", { name: "Request questions" }).last().press("Enter");
          await director.waitForURL("**/items/requests?exam=" + exam + "&target=renal");
          await director.getByLabel("Writer", { exact: true }).selectOption(writer.userId);
          await director.getByLabel("Reviewer", { exact: true }).selectOption(reviewer.userId);
          await director.getByLabel("Due date").fill("2030-03-01");
          await director.getByLabel("Writing brief").fill("Interpret fluid balance");
          await director.getByLabel("Questions", { exact: true }).fill("1");
          await click(director, "Save plan for review");
          await click(director, "Issue assignments");
          await director.getByRole("button", { name: "Print summary" }).waitFor();
          const assignment = director.url();
          await outsider.goto(assignment);
          await outsider.getByText("This request is unavailable to your account.").waitFor();
          expect(await outsider.locator("body").innerText()).not.toContain("fluid balance");
          const expand = (p: Page) =>
            p.getByRole("button", { name: /#1 · Dr Chen/ }).press("Enter");
          await author.goto(base);
          await author.getByRole("link", { name: /Systems II/ }).press("Enter");
          await expand(author);
          await click(author, "Start a new question");
          const popup = author.waitForEvent("popup");
          await author.getByRole("link", { name: "Open my draft" }).press("Enter");
          const editor = await popup;
          await editor
            .locator("[data-qflow-root=ItemEditor][data-qflow-state=ready]")
            .waitFor({ timeout: 10000 });
          await editor.getByRole("button", { name: "Details and standards", exact: true }).click();
          const saved = editor.waitForResponse(
            (r) => r.request().method() === "PUT" && r.url().includes("/api/drafts/"),
          );
          await editor.getByRole("textbox", { name: /^Title/ }).fill("Renal workshop");
          expect((await saved).status()).toBe(200);
          await editor.getByRole("button", { name: "Save item", exact: true }).click();
          await editor.waitForURL(/\/items\/[0-9a-f-]+$/);
          await editor.close();
          await click(author, "Refresh after saving in the editor");
          await click(author, "Choose saved revision");
          await author.getByRole("radio", { name: /Renal workshop/ }).check();
          await author.getByLabel("Rationale", { exact: true }).fill("Private teaching rationale");
          await click(author, "Submit r1");
          await author.getByRole("button", { name: /#1 .*Awaiting review/ }).waitFor();
          await reader.goto(assignment);
          await expand(reader);
          await click(reader, "Reveal scoring and rationale");
          await reader.getByText("Private teaching rationale").waitFor();
          await click(reader, "Approve for this request");
          await reader.getByRole("button", { name: /#1 .*Ready to place/ }).waitFor();
          await director.reload();
          await director.getByRole("checkbox", { name: "Select contribution 1" }).check();
          await director.getByText(/97 → 98/).waitFor();
          await click(director, "Place 1 · 2 still needed");
          await director.getByRole("button", { name: /#1 .*Placed/ }).waitFor();
          const printing = director.waitForEvent("popup");
          await click(director, "Print summary");
          const summary = await printing;
          await summary
            .getByText(/Dr Chen/)
            .first()
            .waitFor();
          expect(await summary.locator("body").innerText()).not.toMatch(
            /Renal workshop|teaching rationale|fluid balance/,
          );
          await summary.close();
          const download = director.waitForEvent("download");
          await click(director, "Download CSV");
          const stream = await (await download).createReadStream();
          let csv = "";
          for await (const chunk of stream) csv += String(chunk);
          expect(csv).toContain("Dr Chen");
          expect(csv).toContain("Placed");
          expect(csv).not.toMatch(/Renal workshop|teaching rationale|fluid balance/);
        } finally {
          await app.close();
        }
      });
    } finally {
      await shutdownDb();
    }
  },
);
