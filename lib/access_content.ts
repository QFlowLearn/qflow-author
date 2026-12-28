import { assessmentContentQtiFragment } from "./assessment_content_qti.ts";
import { parseXmlStrict, serializer, childElements } from "./import/xml_dom.ts";
import {
  filename,
  unsafeDescription,
  type Finding,
  type PreviewBlock,
  type Alternative,
  type AccessSlot,
} from "./access_review.ts";
import { usesColorOnlyInstruction } from "./color_only_instruction.ts";
import {
  validateQti3Accessibility,
  QTI3_ACCESSIBILITY_CORE_VERSION,
  QTI3_ACCESSIBILITY_POLICY_VERSION,
} from "./qti3_accessibility.ts";
import { sha256Hex } from "./sha256.ts";
import { canonicalJsonStringify, projectJsonPersistenceObject } from "./canonical_json.ts";
import type { AssessmentExportDocument } from "./export/assessment.ts";
import { safeMediaUrl } from "./client/safe_media_url.ts";

export const digest = (value: Record<string, unknown>) =>
  sha256Hex(new TextEncoder().encode(canonicalJsonStringify(projectJsonPersistenceObject(value))));
export function inspectContent(xml: string, item = true) {
  const findings: Finding[] = [],
    blocks: PreviewBlock[] = [];
  function flag(level: Finding["level"], code: string, detail = "") {
    findings.push({ level, code, detail });
  }
  let index = 0;
  function visit(el: Element) {
    const name = el.localName;
    if (
      [
        "script",
        "style",
        "qti-correct-response",
        "qti-response-processing",
        "qti-outcome-declaration",
        "qti-feedback-inline",
        "qti-feedback-block",
        "qti-modal-feedback",
        "qti-rubric-block",
      ].includes(name)
    ) {
      if (name.includes("feedback")) flag("manual", "feedback");
      return;
    }
    if (name === "qti-simple-choice") {
      const interaction = el.parentNode as Element;
      const last = blocks.length;
      readChildren(el);
      const first = blocks[last];
      if (first)
        first.response = interaction.getAttribute("max-choices") === "1" ? "radio" : "checkbox";
      return;
    }
    if (name === "qti-text-entry-interaction" || name === "qti-extended-text-interaction")
      blocks.push({ text: "", response: "text" });
    if (name === "img" || visualObject(el)) {
      const src = el.getAttribute(name === "img" ? "src" : "data") ?? "";
      if (!safeMediaUrl(src)) flag("untested", "parser");
      const alt = el.getAttribute("alt") ?? "";
      const clue = ["aria-label", "title", "longdesc", "aria-description"]
        .map((key) => el.getAttribute(key) ?? "")
        .find(unsafeDescription);
      if (clue) flag("error", "image", clue);
      if (!el.hasAttribute("alt") || unsafeDescription(alt) || filename(alt))
        flag("error", "image", alt);
      else if (!alt.trim()) flag("manual", "decorative");
      else if (/peak|highest|lowest|largest|maximum|minimum|más alto|máximo/i.test(alt))
        flag("warning", "inference", alt);
      flag("manual", "units");
      blocks.push({
        index: index++,
        image: safeMediaUrl(src) ?? "",
        text: unsafeDescription(alt) ? "" : alt,
      });
      return;
    }
    if (name === "table") {
      if (el.getElementsByTagName("table").length || !el.getElementsByTagName("th").length)
        flag("warning", "headers");
      if (!/[€$£%]|\b(?:kg|USD|EUR|cm|mm|ms|units?|dollars?)\b/i.test(el.textContent ?? ""))
        flag("warning", "units");
      const table = Array.from(el.getElementsByTagName("tr")).map((row) =>
        childElements(row).map((c) => c.textContent ?? ""),
      );
      if (!el.getElementsByTagName("img").length) {
        blocks.push({ text: "", table });
        return;
      }
    }
    if (name === "math") flag("manual", "math");
    if (["audio", "video", "object"].includes(name))
      flag("manual", el.getElementsByTagName("track").length ? "captions" : "listening");
    if (name.endsWith("-interaction")) {
      const supported =
        /^qti-(?:choice|inline-choice|extended-text|text-entry|match|order|associate|hottext|hotspot|numeric-entry|gap-match|select-point|slider|graphic-order|graphic-gap-match|graphic-associate|upload|drawing|end-attempt)-interaction$/.test(
          name,
        );
      flag(supported ? "manual" : "untested", "keyboard", name);
    }
    readChildren(el);
  }
  function readChildren(el: Element) {
    for (let i = 0; i < el.childNodes.length; i++) {
      const node = el.childNodes[i];
      if (node.nodeType === 1) visit(node as Element);
      else if (node.nodeType === 3 && node.textContent?.trim()) {
        const text = node.textContent.trim();
        if (usesColorOnlyInstruction(text)) flag("warning", "color", text);
        blocks.push({ text });
      }
    }
  }
  const feedback: PreviewBlock[][] = [];
  try {
    const root = parseXmlStrict(xml, "Accessibility").documentElement;
    const body = item ? root.getElementsByTagName("qti-item-body")[0] : root;
    if (!body) throw Error("body");
    visit(body);
    if (item) {
      for (const tag of ["qti-modal-feedback", "qti-feedback-inline", "qti-feedback-block"]) {
        for (const fragment of Array.from(root.getElementsByTagName(tag))) {
          const content = inspectContent(
            "<div>" +
              Array.from(fragment.childNodes)
                .map((n) => serializer.serializeToString(n))
                .join("") +
              "</div>",
            false,
          );
          feedback.push(content.blocks);
          for (const f of content.findings)
            if (f.code !== "sequence")
              flag(f.level, f.code === "image" ? "parser" : f.code, f.detail);
        }
      }
      if (feedback.length && !findings.some((f) => f.code === "feedback"))
        flag("manual", "feedback");
    }
    if (item)
      for (const f of validateQti3Accessibility({ item: xml }).findings) {
        if (f.code.endsWith("parse_failed")) flag("untested", "parser");
        else if (!f.code.endsWith("missing_alt_text")) flag(f.severity, "parser", f.message);
      }
  } catch {
    flag("untested", "parser");
  }
  flag("manual", "sequence");
  return { blocks, findings, ...(feedback.length ? { feedback } : {}) };
}

export function paperDescription(table: string) {
  const rows = table.split(/\r?\n/).map((row) => row.split("\t"));
  return rows
    .slice(1)
    .map((row) => row.map((value, index) => rows[0][index] + " = " + value).join(", "))
    .join("; ");
}

function visualObject(el: Element) {
  return (
    el.localName === "object" &&
    /^qti-(select-point|graphic-gap-match|hotspot)-interaction$/.test(el.parentNode?.nodeName ?? "")
  );
}
export function replaceImages(xml: string, images: Alternative[], paper = false) {
  if (!images.length) return xml;
  const root = parseXmlStrict(xml, "Alternative").documentElement;
  const body = root.getElementsByTagName("qti-item-body")[0] ?? root;
  const nodes = Array.from(body.getElementsByTagName("*")).filter((node) => {
    if (node.localName !== "img" && !visualObject(node)) return false;
    for (let p = node.parentNode; p && p !== body; p = p.parentNode)
      if (
        [
          "qti-feedback-block",
          "qti-feedback-inline",
          "qti-modal-feedback",
          "qti-rubric-block",
        ].includes(p.nodeName)
      )
        return false;
    return true;
  });
  if (nodes.length !== images.length) throw Error("Image count changed");
  for (const image of images) {
    const node = nodes[image.index];
    if (visualObject(node) && (image.decorative || image.table || !image.alt.trim()))
      throw Error("Use an approved alternative form for a non-equivalent visual task.");
    if (paper && image.decorative) {
      node.parentNode!.removeChild(node);
      continue;
    }
    node.setAttribute("alt", image.alt);
    for (const attr of [
      "title",
      "aria-description",
      "aria-label",
      "aria-labelledby",
      "aria-describedby",
      "longdesc",
    ])
      node.removeAttribute(attr);
    if (!image.table) continue;
    const doc = node.ownerDocument;
    const rows = image.table.split(/\r?\n/).map((r) => r.split("\t"));
    const table = doc.createElement("table"),
      tbody = doc.createElement("tbody");
    table.appendChild(tbody);
    for (const [i, row] of rows.entries()) {
      const tr = doc.createElement("tr");
      for (const cell of row) {
        const td = doc.createElement(i ? "td" : "th");
        if (!i) td.setAttribute("scope", "col");
        td.appendChild(doc.createTextNode(cell));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    const insert = node.parentNode as Element;
    const anchor = insert.localName === "p" ? insert : node;
    if (paper) {
      const p = doc.createElement("p");
      p.appendChild(doc.createTextNode(paperDescription(image.table)));
      anchor.parentNode!.insertBefore(p, anchor.nextSibling);
    } else anchor.parentNode!.insertBefore(table, anchor.nextSibling);
  }
  return serializer.serializeToString(root);
}

export async function inventory(
  document: AssessmentExportDocument,
  items: Record<string, string>,
  revisions: Map<string, string>,
  followUp?: ReturnType<typeof import("./follow_up.ts").handoff>,
) {
  const slots: AccessSlot[] = [];
  const form = document.assessment.id;
  const policy = [
    QTI3_ACCESSIBILITY_CORE_VERSION,
    QTI3_ACCESSIBILITY_POLICY_VERSION,
    "assembled-v1",
  ];
  for (const [sectionIndex, part] of document.parts.entries()) {
    const section = part.title;
    const common = { form, policy, section: part.id, sectionIndex, options: part.options };
    const intro = part.options?.instructionsHtml ?? "";
    if (section || intro || part.options?.feedback?.length) {
      const data = inspectContent("<section>" + intro + "</section>", false);
      for (const f of part.options?.feedback ?? []) {
        const fragment = inspectContent("<div>" + f.html + "</div>", false);
        (data.feedback ??= []).push(fragment.blocks);
        data.findings.push({ level: "manual", code: "feedback", detail: f.access });
        for (const finding of fragment.findings)
          if (finding.code !== "sequence")
            data.findings.push({
              ...finding,
              code: finding.code === "image" ? "parser" : finding.code,
            });
      }
      if (sectionIndex === 0 && document.assessment.title)
        data.blocks.unshift({ text: document.assessment.title });
      slots.push({
        id: "section:" + part.id,
        label: section,
        section,
        source: part.id,
        release: "section",
        fingerprint: await digest({
          ...common,
          sectionTitle: section,
          examTitle: sectionIndex === 0 ? document.assessment.title : undefined,
        }),
        ...data,
      });
    }
    for (const [order, p] of part.placements.entries()) {
      const id = p.id;
      const resource = "itemId" in p ? p.itemId : undefined;
      const xml = resource ? items[resource] : undefined;
      const revision = revisions.get(id);
      const marker = xml?.match(/class="qflow-group-([^"]+)"/)?.[1]?.split("_");
      const stage = marker?.[3] === "staged" ? Number(marker[4]) : undefined;
      // A group revision also changes when a later, unreleased exhibit is edited.
      // Keep visible exhibit revisions, sequence and release markers in each placement.
      const presented = xml?.replace(/class="(qflow-group-[^_"]+)_\d+_/g, 'class="$1_');
      const fingerprint = await digest({ ...common, order, p, revision, xml: presented });
      const data =
        "content" in p
          ? inspectContent(assessmentContentQtiFragment(p.content), false)
          : inspectContent(xml ?? "");
      if ("content" in p) {
        const c = p.content;
        if (c.kind === "image" && unsafeDescription(c.longDescription))
          data.findings.push({ level: "error", code: "parser", detail: c.longDescription });
        if (c.kind === "video-link")
          data.findings.push({ level: "manual", code: "listening", detail: c.networkNotice });
      }
      slots.push({
        id,
        label: String(order + 1),
        section,
        exhibits: Array.from(xml?.matchAll(/class="qflow-exhibit-([^"]+)"/g) ?? [], (m) => m[1]),
        source: revision ?? id,
        resource,
        stage,
        release: stage ? "stage" : "placement",
        fingerprint,
        ...data,
      });
    }
  }
  if (followUp)
    slots.push({
      id: "follow-up",
      label: "",
      section: "",
      source: "follow-up",
      release: "follow-up",
      fingerprint: await digest({ form, policy, followUp }),
      blocks: followUp.tasks.flatMap(({ activity: a }) =>
        [a.title, a.why, a.action, a.resource, a.contact].filter(Boolean).map((text) => ({ text })),
      ),
      findings: [{ level: "manual", code: "followUp", detail: "" }],
    });
  return slots;
}
