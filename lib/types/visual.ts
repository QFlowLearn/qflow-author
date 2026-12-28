import { sanitizedQti3BodyFragment } from "./qti3_writer_adapter.ts";
export type Visual = {
  source: string;
  alt: string;
  caption: string;
  comparison: string;
  width: number;
  height: number;
  stack: boolean;
  aligned: boolean;
  partial: boolean;
  pixels: number;
  unit: string;
  review?: string;
};
export type FigureDraft = {
  selectPointImageAlt?: string;
  graphicBackgroundAlt?: string;
  hotspotImageAlt?: string;
  selectPointCorrectPoints?: string[];
  visual?: Visual;
  selectPointImageSrc?: string;
  selectPointImageWidth?: number;
  selectPointImageHeight?: number;
  graphicBackgroundSrc?: string;
  hotspotImageSrc?: string;
  selectPointTargets?: unknown;
  targets?: unknown;
  choices?: unknown;
  correctPairs?: unknown;
  correctIds?: unknown;
  maxChoices?: number;
  maxAssociations?: number;
  responseIdentifier?: string;
};
export function geometry(d: FigureDraft) {
  const { review: _, ...v } = d.visual!;
  return JSON.stringify(
    [
      v,
      d.selectPointImageAlt,
      d.hotspotImageAlt,
      d.graphicBackgroundAlt,
      d.selectPointCorrectPoints,
      d.selectPointImageSrc,
      d.selectPointImageWidth,
      d.selectPointImageHeight,
      d.graphicBackgroundSrc,
      d.hotspotImageSrc,
      d.selectPointTargets,
      d.targets,
      d.choices,
      d.correctPairs,
      d.correctIds,
      d.maxChoices,
      d.maxAssociations,
      d.responseIdentifier,
    ],
    (_k, o) =>
      o && typeof o === "object" && !Array.isArray(o)
        ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : o,
  );
}
export function visualErrors(d: FigureDraft) {
  const v = d.visual;
  if (!v) return [];
  const errors: string[] = [];
  if (
    ![v.width, v.height].every((n) => Number.isSafeInteger(n) && n > 0) ||
    (d.selectPointImageSrc &&
      (v.width !== d.selectPointImageWidth || v.height !== d.selectPointImageHeight))
  )
    errors.push("Confirm the oriented image dimensions in pixels.");
  if (
    !v.caption?.trim() ||
    (v.source &&
      (!v.alt?.trim() ||
        !v.comparison?.trim() ||
        !sanitizedQti3BodyFragment('<img src="' + escape(v.source) + '" alt="a" />').includes(
          "src=",
        )))
  )
    errors.push("Provide a caption, valid comparison image and accessible description.");
  const targets = d.selectPointTargets ?? d.targets ?? (d.hotspotImageSrc ? d.choices : undefined);
  if (
    Array.isArray(targets) &&
    targets.some((target) => {
      if (target.shape === "default") return false;
      const coords = String(target.coords)
        .split(/[,\s]+/)
        .map(Number);
      if (coords.some((n) => !Number.isFinite(n) || n < 0)) return true;
      if (target.shape === "circle") {
        const [x, y, r] = coords;
        return coords.length !== 3 || !r || r > x || r > y || x + r > v.width || y + r > v.height;
      }
      return (
        coords.some((n, i) => n > (i % 2 ? v.height : v.width)) ||
        (target.shape === "rect"
          ? coords.length !== 4 || coords[2] <= coords[0] || coords[3] <= coords[1]
          : coords.length < 6 || coords.length % 2 !== 0)
      );
    })
  )
    errors.push("Fit every scored region inside the oriented image.");
  if (v.aligned && !v.source) errors.push("Linking requires a comparison image.");
  if (
    (v.pixels || v.unit) &&
    (!Number.isFinite(v.pixels) ||
      v.pixels < 0.000001 ||
      v.pixels >= 1e21 ||
      !/^([a-zA-Zµμ]{1,10})$/.test(v.unit))
  )
    errors.push("Specify positive pixels per unit and a unit, or clear both.");
  if (v.partial && Array.isArray(d.correctPairs)) {
    const ids = d.correctPairs.map((p) => p.choiceId);
    if (
      new Set(ids).size !== ids.length ||
      !Array.isArray(d.choices) ||
      d.choices.some((c) => (c.matchMax ?? 1) !== 1)
    )
      errors.push("Use each label once for partial credit.");
  }
  if (v.review !== geometry(d))
    errors.push("Review the figure alignment, regions and alternatives after changes.");
  return errors;
}
function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
export function visualBody(d: FigureDraft, body = "") {
  const v = d.visual;
  if (!v) return sanitizedQti3BodyFragment(body);
  const mode = [
    "qflow-figure",
    v.stack ? "stack" : "row",
    v.aligned ? "linked" : "free",
    String(v.pixels).replace(".", "_"),
    v.unit.replace(/[µμ]/g, "u"),
  ].join("-");
  const ref = v.source
    ? '<p class="qflow-reference"><strong>' +
      escape(v.comparison) +
      '</strong><img src="' +
      escape(v.source) +
      '" alt="' +
      escape(v.alt) +
      '" /></p>'
    : "";
  return sanitizedQti3BodyFragment(
    body + ref + '<p class="' + mode + '"><strong>' + escape(v.caption) + "</strong></p>",
  );
}
