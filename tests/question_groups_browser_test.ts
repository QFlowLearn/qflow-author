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
  "keyboard authoring and preview isolate staged and private materials on a narrow screen",
  {
    skip: process.env.QFLOW_BROWSER_TESTS !== "1",
    timeout: 90000,
  },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    try {
      await withRequestExam(async (ctx, _actors, exam) => {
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
          const session = await app.newContext({ authSession: await createSession(ctx) });
          const page = await session.newPage();
          await page.setViewportSize({ width: 390, height: 844 });
          page.setDefaultTimeout(6000);
          const press = (name: string) =>
            page.getByRole("button", { name, exact: true }).first().press("Enter");
          await page.goto(app.baseUrl + "/items/groups?exam=" + exam);
          await press("Add question");
          await press("Add question");
          await page.getByLabel("Group title").fill("A reading exercise");
          await page.getByRole("combobox", { name: /Navigation/ }).selectOption("staged");
          await press("+ Passage");
          await page.getByLabel("Heading").fill("Reading");
          await page.getByLabel("Content", { exact: true }).fill("Passage for both questions");
          await press("+ Code");
          await page.getByLabel("Heading").last().fill("Output");
          await page.getByLabel("Content", { exact: true }).last().fill("Later result");
          await page.getByRole("checkbox", { name: "1", exact: true }).last().press("Space");
          await page.getByLabel("Private faculty notes").fill("Secret");
          await press("+ Image");
          await page.getByLabel("Heading").last().fill("Quarterly revenue");
          const uploaded = page.waitForResponse((r) => r.url().endsWith("/api/uploads"));
          await page.locator('input[type="file"]').setInputFiles({
            name: "chart.svg",
            mimeType: "image/svg+xml",
            buffer: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="64"><text y="30">USD Q1 42 Q2 68</text></svg>',
            ),
          });
          expect((await uploaded).ok()).toBe(true);
          await page.getByLabel("Image description").fill("chart.png");
          await press("Save group");
          await page.getByText("Saved", { exact: true }).waitFor();
          expect(await page.locator("pre").filter({ hasText: "Later result" }).count()).toBe(0);
          await press("2");
          await page.locator("pre").filter({ hasText: "Later result" }).waitFor();
          await press("1");
          expect(await page.locator("pre").filter({ hasText: "Later result" }).count()).toBe(0);
          await press("Insert group");
          await page.getByRole("button", { name: "Remove group from exam" }).waitFor();
          await page.reload();
          await page.getByRole("button", { name: /A reading exercise/ }).press("Enter");
          expect(await page.getByLabel("Private faculty notes").inputValue()).toBe("Secret");
          const url = app.baseUrl + "/assessments/" + exam + "?tool=assessment-plan#access-review";
          await page.goto(url);
          const dlg = page.getByRole("dialog", { name: "Accessibility review" });
          await dlg.getByRole("searchbox").fill("quarterly");
          await dlg
            .getByRole("button", { name: /Stage 1/ })
            .first()
            .press("Enter");
          await dlg.getByLabel("Decision").selectOption("replace");
          await dlg.getByLabel("Image description 1").fill("Quarterly revenue in USD");
          await dlg.getByLabel(/Data table/).fill("Quarter\tUSD\nQ1\t42\nQ2\t68");
          await dlg.getByLabel(/Private rationale/).fill("Check both amounts");
          await dlg.getByLabel("Independent reviewer").selectOption(_actors[0].userId);
          await press("Student preview");
          expect(await dlg.innerHTML()).not.toMatch(/Later result|Secret|Check both amounts/);
          expect(await dlg.getByRole("columnheader", { name: "USD" }).count()).toBe(1);
          await press("Back to review");
          await press("Request review");
          await dlg.getByText("Awaiting review", { exact: true }).first().waitFor();
          await saveUserSettings(_actors[0].userId, createInitialUserSettings("es-ES"));
          const peer = await app.newContext({ authSession: await createSession(_actors[0]) });
          const second = await peer.newPage();
          second.setDefaultTimeout(8000);
          await second.setViewportSize({ width: 320, height: 850 });
          await second.goto(url);
          const review = second.getByRole("dialog", { name: "Revisión de accesibilidad" });
          await review.getByRole("checkbox", { name: /Comprobé/ }).press("Space");
          await review.getByRole("button", { name: "Aprobar decisión" }).press("Enter");
          await review.getByText("Aprobado", { exact: true }).first().waitFor();
          await peer.close();
        } finally {
          await app.close();
        }
      });
    } finally {
      await shutdownDb();
    }
  },
);
