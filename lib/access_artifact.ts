import { unzipSync, strFromU8 } from "fflate";
import { parseXmlStrict } from "./import/xml_dom.ts";
import type { ReviewRow } from "./access_review.ts";

// Inspect the bytes returned by the target converter, not the pre-conversion draft.
export function artifactEvidence(
  bytes: Uint8Array,
  review: { edition: string; ready: boolean; rows: ReviewRow[] },
  native: boolean,
) {
  const codes = new Set<string>();
  if (!review.ready) codes.add("qflow.access.pending");
  try {
    const files = unzipSync(bytes);
    const paths = Object.keys(files).filter((p) => /\.xml$/i.test(p));
    if (!paths.length) throw Error("No XML");
    for (const row of review.rows) {
      if (row.status !== "approved") {
        if (row.candidate?.length || row.decision?.resolution.images.length)
          codes.add("qflow.access.omitted");
        continue;
      }
      const images = row.decision!.resolution.images;
      const path = row.resource
        ? "items/" + row.resource + ".xml"
        : paths.find((p) => p !== "imsmanifest.xml" && !p.startsWith("items/"));
      if (!path || !files[path]) {
        if (images.length || row.resource) codes.add("qflow.access.unverified");
        continue;
      }
      const root = parseXmlStrict(strFromU8(files[path]), "Exported content").documentElement;
      const nodes = Array.from(root.getElementsByTagName("img"));
      const media = ["img", "source", "audio", "video", "track", "object"].flatMap((tag) =>
        Array.from(root.getElementsByTagName(tag)),
      );
      for (const node of media) {
        if (
          ["audio", "video"].includes(node.localName) &&
          !node.hasAttribute("src") &&
          node.getElementsByTagName("source").length
        )
          continue;
        const src = node.getAttribute(node.localName === "object" ? "data" : "src");
        if (
          !src ||
          /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src) ||
          !files[
            decodeURIComponent(new URL(src, "https://package.invalid/" + path).pathname.slice(1))
          ]
        )
          codes.add("qflow.access.media_unverified");
      }
      for (const change of images) {
        const node = row.resource
          ? nodes[change.index]
          : nodes.find((n) => n.getAttribute("alt") === change.alt);
        if (!node || !node.hasAttribute("alt") || node.getAttribute("alt") !== change.alt)
          codes.add("qflow.access.omitted");
        if (change.table) {
          const match = Array.from(root.getElementsByTagName("table")).some(
            (table) =>
              Array.from(table.getElementsByTagName("tr"))
                .map((r) =>
                  Array.from(r.childNodes)
                    .filter((c) => c.nodeType === 1)
                    .map((c) => c.textContent)
                    .join("\t"),
                )
                .join("\n") === change.table.replaceAll("\r", "") &&
              table.getElementsByTagName("th").length > 0,
          );
          if (!match) codes.add(row.resource ? "qflow.access.omitted" : "qflow.access.transformed");
        }
      }
    }
  } catch {
    codes.add("qflow.access.unverified");
  }
  if (!native) codes.add("qflow.access.destination_review");
  if (!codes.size) codes.add("qflow.access.preserved." + review.edition);
  return [...codes];
}
