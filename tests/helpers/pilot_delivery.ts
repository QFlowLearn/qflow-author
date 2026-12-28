import { expect } from "vitest";
import { chromium } from "playwright";

import { startFetchServer } from "./fetch_server.ts";
import { signDeliveryValue } from "../../lib/delivery_signature.ts";
import {
  parseDeliveryPublishResponsePayload,
  type DeliveryPublishRequest,
} from "../../lib/delivery_publish.ts";

/** Only the loopback dev worker. Supply its local test bindings explicitly. */
export async function publishPilot(request: DeliveryPublishRequest, bytes: Uint8Array) {
  const admin = process.env["QFLOW_HARBOR_TEST_ADMIN_KEY"];
  const secret = process.env["QFLOW_HARBOR_TEST_SIGNING_SECRET"];
  const runner = process.env["QFLOW_HARBOR_TEST_RUNNER_KEY"];
  const tenantId = process.env["QFLOW_HARBOR_TEST_TENANT_ID"];
  if (!admin || !runner || !secret || !tenantId)
    throw Error("Set local Deliver pilot test bindings.");
  const origin = "http://127.0.0.1:8787";
  const linked = await fetch(origin + "/internal/admin/qflow-tenants", {
    method: "POST",
    headers: { "content-type": "application/json", "x-harbor-admin-key": admin },
    body: JSON.stringify({
      tenantId,
      qflowTenantId: request.qflowTenantId,
      entitlementStatus: "active",
    }),
  });
  expect(linked.status, await linked.text()).toBe(200);
  const server = await startFetchServer((req) =>
    req.headers.get("x-runner-key") === runner
      ? new Response(new Uint8Array(bytes), { headers: { "content-type": "application/zip" } })
      : new Response(null, { status: 403 }),
  );
  try {
    const body = JSON.stringify({ ...request, packageUrl: server.origin + "/pilot.zip" });
    const response = await fetch(origin + "/internal/qflow/publish", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-harbor-qflow-signature": await signDeliveryValue(body, secret),
      },
    });
    const raw = await response.json();
    expect(response.ok, JSON.stringify(raw).slice(0, 350)).toBe(true);
    // Local HTTP preview links cannot be trusted as production HTTPS links.
    const result = parseDeliveryPublishResponsePayload(
      { ...raw, links: undefined },
      request.publishId,
    );
    if (!result || !result.version.sourcePackageSha256)
      throw Error("Missing published package evidence");
    return result;
  } finally {
    await server.close();
  }
}
export async function exercisePilot(version: string) {
  const origin = "http://127.0.0.1:5173";
  const browser = await chromium.launch();
  const trials = [];
  try {
    for (const [label, cell, energy, score, first, second] of [
      ["full", "Nucleus", ["Energy", "Momentum"], 3, 1, 2],
      ["incorrect", "Cell wall", ["Temperature"], 0, 0, 0],
      ["partial", "Cell wall", ["Energy"], 1, 0, 1],
      ["blank", "", [], 0, 0, 0],
      ["corrected", "Nucleus", ["Energy"], 2, 1, 1],
    ] as const) {
      const page = await browser.newPage();
      await page.goto(origin + "/?mode=preview&assessmentVersionId=" + version);
      page.setDefaultTimeout(8000);
      if (label === "corrected") await page.getByText("Cell wall", { exact: true }).click();
      if (cell) await page.getByText(cell, { exact: true }).click();
      await page.getByTestId("next-item-button").click();
      for (const answer of energy) {
        const saved = page.waitForResponse(
          (r) =>
            r.url().endsWith("/events") && !!r.request().postData()?.includes("response.changed"),
        );
        await page.getByText(answer, { exact: true }).click();
        expect((await saved).ok()).toBe(true);
      }
      const body = page.locator("body");
      expect(await body.innerText()).not.toMatch(/correct answer|reserved explanation/i);
      await page.getByTestId("submit-attempt-button").click();
      await page.locator(".completion-panel .score-value").waitFor({ timeout: 45000 });
      await page.getByRole("button", { name: "View results" }).click();
      const total = page.getByTestId("latest-submitted-score");
      await total.filter({ hasText: /^\d/ }).waitFor({ timeout: 45000 });
      expect(await total.innerText(), await body.innerText()).toBe(score + " / 3");
      expect(await body.innerText()).not.toMatch(/correct answer/i);
      const attempt = await page.getByTestId("practice-reference").textContent();
      trials.push({
        label,
        attempt,
        total: score,
        items: [
          { answered: !!cell, score: first, explanation: null },
          {
            answered: energy.length > 0,
            score: second,
            explanation: label === "full" ? "Reserved explanation" : null,
          },
        ],
      });
      await page.close();
    }
    return trials;
  } finally {
    await browser.close();
  }
}
