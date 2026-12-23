import { expect, test } from "vitest";
import { createServer } from "node:http";
import { shutdownDb } from "../lib/db.ts";
import { signDeliveryValue } from "../lib/delivery_signature.ts";
import { createSession } from "../lib/services/auth_sessions.ts";
import { saveUserSettings } from "../lib/services/user_settings.ts";
import { createInitialUserSettings } from "../lib/settings.ts";
import { facultyAccounts } from "./helpers/exam_faculty.ts";
import { withEnrichmentWorkspace } from "./helpers/enrichment_workspace.ts";
import { withPublishedExam } from "./helpers/post_exam.ts";
import { openLocalAppBrowser } from "../tools/local_app_browser.ts";
import { builtWorkerBrowserEnvironment } from "./helpers/built_worker_environment.ts";
import { requireQaDatabaseUrl } from "./helpers/qa_database.ts";

test(
  "a signed review arrives through the built application, remains scoped, and blocks both destinations",
  {
    skip: process.env.QFLOW_BROWSER_TESTS !== "1",
    timeout: 90000,
  },
  async () => {
    const databaseUrl = requireQaDatabaseUrl(process.env.DATABASE_URL);
    try {
      await withEnrichmentWorkspace(async (ctx) => {
        await saveUserSettings(ctx.userId, createInitialUserSettings("en-US"));
        const { accounts, cleanup } = await facultyAccounts(ctx);
        try {
          await withPublishedExam(ctx, 100, async ({ source, snapshot, exam, rows }) => {
            const secret = crypto.randomUUID();
            let granted = true;
            const server = createServer((req, res) => {
              let body = "";
              req.on("data", (chunk) => {
                body += String(chunk);
              });
              req.on("end", () => {
                signDeliveryValue(body, secret)
                  .then((signature) => {
                    const input = JSON.parse(body);
                    if (
                      signature !== req.headers["x-harbor-qflow-signature"] ||
                      input.scope !== "review-evidence-v1" ||
                      input.qflowTenantId !== ctx.tenantId
                    ) {
                      res.writeHead(403);
                      res.end();
                      return;
                    }
                    const shared = granted && input.actorId === ctx.userId;
                    const schema = "qflow.review-evidence.v1";
                    if (
                      input.assignment &&
                      (!shared ||
                        input.publish !== source.publish ||
                        input.assignment !== source.assignment)
                    ) {
                      res.writeHead(404);
                      res.end();
                      return;
                    }
                    res.writeHead(200, { "content-type": "application/json" });
                    res.end(
                      JSON.stringify(
                        input.assignment
                          ? { schema, source, snapshot }
                          : { schema, sources: shared ? [source] : [] },
                      ),
                    );
                  })
                  .catch(() => res.destroy());
              });
            });
            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            try {
              const addr = server.address();
              if (!addr || typeof addr === "string") expect.unreachable();
              const app = await openLocalAppBrowser({
                endpoint: {
                  _tag: "ManagedLocalApp",
                  isolation: "fixture",
                  portRange: { first: 5510, lastExclusive: 5520 },
                  environment: {
                    ...builtWorkerBrowserEnvironment,
                    DATABASE_URL: databaseUrl,
                    QFLOW_DELIVERY_STATE_URL:
                      "http://127.0.0.1:" + addr.port + "/internal/qflow/state",
                    QFLOW_DELIVERY_SIGNING_SECRET: secret,
                  },
                },
                headless: true,
              });
              try {
                const owner = await app.newContext({ authSession: await createSession(ctx) });
                const page = await owner.newPage();
                page.setDefaultTimeout(7000);
                const button = (name: string) => page.getByRole("button", { name, exact: true });
                const base = app.baseUrl + "/assessments/" + exam.id;
                await page.goto(base + "?tool=assessment-export");
                await page
                  .getByRole("link", { name: "Review results from Deliver" })
                  .press("Enter");
                await page
                  .getByRole("combobox", { name: "Administration" })
                  .first()
                  .selectOption(source.assignment);
                await button("Preview results").press("Enter");
                await page.getByText(/Matched uses 100 · Unmatched 0 · On hold 2/).waitFor();
                await button("Save findings").press("Enter");
                await page.getByRole("heading", { name: /Post-exam follow-up · 4/ }).waitFor();
                await page.getByRole("checkbox", { name: "Assign #38" }).check();
                await page.getByRole("checkbox", { name: "Assign #72" }).check();
                await page
                  .getByRole("combobox", { name: "Owner" })
                  .last()
                  .selectOption(accounts[0].userId);
                await page.getByLabel("Due date").last().fill("2030-01-01");
                await button("Assign (2)").press("Enter");
                await page
                  .getByText(/Dr Chen · 2030/)
                  .first()
                  .waitFor();
                await page.getByRole("button", { name: /#38 · v1 · Revise/ }).press("Enter");
                await page.getByRole("link", { name: "Edit latest revision" }).waitFor();
                const popup = page.waitForEvent("popup");
                await button("Print follow-up record").press("Enter");
                const record = await popup;
                await record
                  .getByText(/Dr Chen/)
                  .first()
                  .waitFor();
                expect(await record.locator("body").innerText()).not.toMatch(
                  /Cell question|Nucleus|DNA/,
                );
                await record.close();
                await page.goto(base);
                await page.getByRole("link", { name: /Resolve question holds/ }).waitFor();
                for (const target of ["delivery", "canvas"]) {
                  const r = await page.request.post(
                    app.baseUrl + "/api/assessments/" + exam.id + "/publish/" + target,
                    {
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
                    },
                  );
                  expect(r.status()).toBe(409);
                  expect(await r.json()).toMatchObject({ error: "QuestionReuseBlocked" });
                }
                const resume = await page.request.post(
                  app.baseUrl +
                    "/api/assessments/" +
                    exam.id +
                    "/canvas-publishes/" +
                    crypto.randomUUID() +
                    "/resume",
                  { headers: { origin: app.baseUrl } },
                );
                expect(resume.status()).toBe(409);
                expect(await resume.json()).toMatchObject({ error: "QuestionReuseBlocked" });
                await page.goto(app.baseUrl + "/items/" + rows[37].questionId);
                await page
                  .getByRole("link", { name: "Question performance history" })
                  .press("Enter");
                await page
                  .getByText(/42\/120/)
                  .first()
                  .waitFor();
                await page
                  .getByText(/96\/120/)
                  .first()
                  .waitFor();
                granted = false;
                await page.reload();
                await page.getByText("Results withheld", { exact: true }).waitFor();
                expect(await page.locator("body").innerText()).not.toMatch(
                  /Systems II|42\/120|96\/120/,
                );
                await owner.close();
              } finally {
                await app.close();
              }
            } finally {
              server.close();
            }
          });
        } finally {
          await cleanup();
        }
      });
    } finally {
      await shutdownDb();
    }
  },
);
