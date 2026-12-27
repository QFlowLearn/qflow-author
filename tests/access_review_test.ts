import { expect, test } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { inspectContent, replaceImages } from "../lib/access_content.ts";
import { artifactEvidence } from "../lib/access_artifact.ts";
import {
  assess,
  validResolution,
  type AccessSlot,
  type AccessEvent,
} from "../lib/access_review.ts";

const slot: AccessSlot = {
  id: "question",
  label: "4",
  section: "Statistics",
  source: "rev",
  fingerprint: "abc",
  release: "placement",
  resource: "chart",
  ...inspectContent(
    '<div><img src="/chart.svg" alt="Graph of the correct answer, option C"/></div>',
    false,
  ),
};
const chart = { index: 0, alt: "Sales in USD", decorative: false, table: "Quarter\tUSD\nQ1\t42" };
const decision = {
  mode: "replace" as const,
  note: "Preserves the evidence",
  owner: "",
  expires: "",
  images: [chart],
};
const event: AccessEvent = {
  id: "one",
  target: "Deliver",
  slot: slot.id,
  fingerprint: slot.fingerprint,
  resolution: decision,
  author: "a",
  reviewer: "b",
  at: "2026-12-01",
  signed: "2026-12-02",
};
const today = "2026-12-03";
test("distinguishes unsupported interactions, human judgments and deterministic errors", () => {
  const { findings } = inspectContent(
    '<div><p>Select the blue option</p><table><tr><td><table><tr><td>9</td></tr></table></td></tr></table><math><mi>x</mi></math><video><track kind="captions"/></video><audio/><qti-unknown-interaction/><img alt="chart.png" src="/chart"/><img alt="Revenue peaked in Q3" src="/chart"/></div>',
    false,
  );
  expect(findings.map((f) => f.level + " " + f.code)).toEqual(
    expect.arrayContaining([
      "warning color",
      "warning headers",
      "warning units",
      "manual math",
      "manual listening",
      "manual captions",
      "untested keyboard",
      "error image",
      "warning inference",
    ]),
  );
  expect(inspectContent("<invalid/>").findings).toContainEqual(
    expect.objectContaining({ level: "untested" }),
  );
  expect(JSON.stringify(slot.blocks)).not.toContain("option C");
  expect(validResolution({ ...decision, mode: "confirm" }, slot, today)).toBeUndefined();
});
test("safe reading order excludes feedback and scoring declarations", () => {
  const result = inspectContent(
    "<qti-assessment-item><qti-response-declaration><qti-correct-response>key</qti-correct-response></qti-response-declaration><qti-item-body><p>First</p><qti-feedback-block>Secret</qti-feedback-block><qti-simple-choice>Second</qti-simple-choice></qti-item-body></qti-assessment-item>",
  );
  expect(result.blocks.map((b) => b.text)).toEqual(["First", "Second"]);
});
test("rejects blank cells, uneven tables, misleading alternatives and decorative contradictions", () => {
  for (const patch of [
    { alt: "Revenue.png" },
    { alt: "Correct choice B" },
    { table: "Q\tUSD\n1" },
    { table: "a\tb\n \t2" },
    { decorative: true },
  ]) {
    expect(
      validResolution({ ...decision, images: [{ ...chart, ...patch }] }, slot, today),
    ).toBeUndefined();
  }
  const image = { index: 0, alt: "", decorative: true, table: "" };
  const decorative = validResolution({ ...decision, images: [image] }, slot, today)!;
  expect(
    replaceImages(
      '<div><img src="/chart.svg" title="Answer key" aria-label="B"/></div>',
      decorative.images,
    ),
  ).toBe('<div><img src="/chart.svg" alt=""/></div>');
});
test("a listening exception needs ownership and a real expiry date, and stays destination specific", () => {
  const listening = { ...slot, ...inspectContent("<audio/>", false) };
  const exception = { ...decision, mode: "exception", images: [], expires: "2027-02-29" };
  expect(validResolution(exception, listening, today)).toBeUndefined();
  expect(validResolution({ ...exception, owner: "Faculty" }, listening, today)).toBeUndefined();
  const resolution = validResolution(
    { ...exception, owner: "Faculty", expires: today },
    listening,
    today,
  )!;
  const book = { events: [{ ...event, resolution }] };
  expect(assess(listening, "Deliver", book, today).status).toBe("approved");
  expect(assess(listening, "Deliver", book, "2026-12-04").status).toBe("expired");
  expect(assess(listening, "printable-pack", book, today).status).toBe("open");
});
test("checks final ZIP values, media and headers independently of approval", () => {
  const row = assess(slot, "Deliver", { events: [event] }, today);
  const check = (xml: string) =>
    artifactEvidence(
      zipSync({ "items/chart.xml": strToU8(xml), "assets/chart.svg": strToU8("<svg/>") }),
      { ready: true, rows: [row], edition: "abc" },
      true,
    );
  const xml = replaceImages('<div><img src="../assets/chart.svg"/></div>', [chart]);
  expect(
    check(
      xml.replace(
        "</div>",
        '<video><source src="../assets/video.mp4"/><track src="../missing.vtt"/></video></div>',
      ),
    ),
  ).toContain("qflow.access.media_unverified");
  expect(check(xml)).toEqual(["qflow.access.preserved.abc"]);
  expect(check(xml.replace(">42<", ">45<"))).toContain("qflow.access.omitted");
  expect(check(xml.replaceAll("th ", "td ").replaceAll("</th>", "</td>"))).toContain(
    "qflow.access.omitted",
  );
  expect(check(xml.replace("chart.svg", "absent.svg"))).toContain("qflow.access.media_unverified");
});
