import { test, expect } from "vitest";
import { scoreQtiItemServerSide } from "@longsightgroup/qti3-core";
import { defaultsGraphicGapMatch } from "../lib/types/graphic_gap_match.ts";
import { inspectContent, replaceImages } from "../lib/access_content.ts";
import { exportQti3TestItemXml } from "./qti3_writer_test_helpers.ts";
import { defaultsSelectPoint, validateSelectPoint } from "../lib/types/select_point.ts";
import { geometry } from "../lib/types/visual.ts";
function example() {
  const d = defaultsSelectPoint();
  Object.assign(d, {
    selectPointImageSrc: "after.png",
    selectPointImageWidth: 2400,
    selectPointImageHeight: 1600,
    selectPointImageAlt: "After load",
    selectPointCorrectPoints: ["1200 800"],
    selectPointTargets: [{ shape: "rect", coords: "1100,700,1300,900", mappedValue: 1 }],
    visual: {
      width: 2400,
      height: 1600,
      source: "before.png",
      caption: "After",
      comparison: "Before",
      alt: "Before load",
      aligned: true,
      stack: false,
      partial: false,
      pixels: 10,
      unit: "mm",
    },
  });
  d.visual!.review = geometry(d);

  return d;
}
function score(xml: string, response: string | string[]) {
  const result = scoreQtiItemServerSide({ itemXml: xml, trustedResponses: { RESPONSE: response } });
  if (!result.ok) throw Error(JSON.stringify(result));
  return result.score;
}
test("the archived point maps closed edges, overlaps and outside clicks in source pixels", () => {
  const draft = example();
  draft.selectPointTargets!.push({ shape: "rect", coords: "1200,800,1500,1000", mappedValue: 2 });
  draft.visual!.review = geometry(draft);
  const xml = exportQti3TestItemXml("select_point", draft);
  expect(xml).toContain('class="qflow-figure-row-linked-10-mm"');
  expect(xml).not.toContain("review");
  for (const [response, points] of [
    ["1099 700", 0],
    ["1100 700", 1],
    ["1200 800", 1],
    ["1300 900", 1],
    ["1301 900", 2],
    ["2400 1600", 0],
  ] as const)
    expect(score(xml, response)).toBe(points);
});
test("replacing or cropping a figure, editing a key or removing units invalidates approval", () => {
  for (const patch of [
    { selectPointImageSrc: "crop.png" },
    { selectPointImageWidth: 1800 },
    { selectPointTargets: [] },
  ]) {
    const d = { ...example(), ...patch };
    expect(validateSelectPoint(d).join()).toMatch(/Review/);
    expect(() => exportQti3TestItemXml("select_point", d)).toThrow(/Review/);
  }
  const d = example();
  d.visual!.unit = "";
  expect(validateSelectPoint(d).join()).toContain("unit");
});
test("review covers the reference and response asset separately, without changing scoring", () => {
  const xml = exportQti3TestItemXml("select_point", example())
    .replaceAll('="before.png"', '="/before.png"')
    .replaceAll('="after.png"', '="/after.png"');
  const figures = inspectContent(xml).blocks.filter((b) => b.image);
  expect(figures.map((b) => b.image)).toEqual(["/before.png", "/after.png"]);
  const alternatives = figures.map((_, index) => ({
    index,
    alt: "Plate " + index,
    decorative: false,
    table: "",
  }));
  const modified = replaceImages(xml, alternatives);
  expect(modified).toContain('alt="Plate 1"');
  expect(score(modified, "1200 800")).toBe(1);
  alternatives[1].decorative = true;
  expect(() => replaceImages(xml, alternatives)).toThrow(/alternative form/);
});
test("partial credit for label placement is limited to one award per unique pair", () => {
  const d = defaultsGraphicGapMatch();
  d.visual = { ...example().visual!, partial: true };
  d.visual.review = geometry(d);
  const xml = exportQti3TestItemXml("graphic_gap_match", d);
  expect(xml).toContain('max-associations="2"');
  expect(score(xml, ["A T1", "B T2"])).toBe(2);
  expect(score(xml, ["A T1"])).toBe(1);
  expect(score(xml, ["B T1", "A T2"])).toBe(0);
  expect(score(xml, ["A T1", "A T1"])).toBe(1);
  d.correctPairs[1].choiceId = "A";
  d.visual.review = geometry(d);
  expect(() => exportQti3TestItemXml("graphic_gap_match", d)).toThrow(/each label/);
});
