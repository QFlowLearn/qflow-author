// Keep the paper and marking guide separate. Never clone the live player's answers.
export function figurePaper(doc: Document, xml: string, key: boolean, title: string) {
  const body = new DOMParser().parseFromString(xml, "application/xml");
  const interaction = body.querySelector(
    "qti-select-point-interaction,qti-hotspot-interaction,qti-graphic-gap-match-interaction",
  );
  const object = interaction?.querySelector("object");
  if (!object || !interaction) throw Error("Missing figure");
  function add(tag: string, text = "") {
    const el = doc.createElement(tag);
    el.textContent = text;
    doc.body.appendChild(el);
    return el;
  }
  doc.title = title;
  doc.body.style.cssText =
    "max-width:185mm;margin:auto;padding:6mm;font:12pt/1.4 Georgia,serif;color:#162533";
  add("h1", title).style.fontSize = "18pt";
  add("p", interaction.querySelector("qti-prompt")?.textContent ?? "");
  const ref = body.querySelector(".qflow-reference img");
  const assets: HTMLImageElement[] = [];
  function image(node: Element, caption: string) {
    const src = node.getAttribute("src") || node.getAttribute("data");
    if (
      !src ||
      !/^(?:https?:|blob:|data:image\/|\/|[.\w-])/i.test(src) ||
      /^javascript:/i.test(src)
    )
      throw Error("Invalid figure");
    const figure = add("section");
    figure.style.cssText = "break-inside:avoid;margin-bottom:5mm";
    const label = doc.createElement("strong");
    label.textContent = caption;
    figure.appendChild(label);
    const frame = doc.createElement("div");
    frame.style.cssText = "position:relative;width:fit-content;max-width:100%;margin:auto";
    const img = doc.createElement("img");
    img.src = src;
    img.alt = node.getAttribute("alt") ?? "";
    img.style.cssText =
      "display:block;max-height:" + (ref ? 82 : 148) + "mm;max-width:100%;height:auto";
    frame.appendChild(img);
    figure.appendChild(frame);
    assets.push(img);
    return frame;
  }
  if (ref) image(ref, body.querySelector(".qflow-reference strong")?.textContent ?? "");
  const frame = image(object, body.querySelector('p[class^="qflow-figure-"]')?.textContent ?? "");
  const width = Number(object.getAttribute("width")),
    height = Number(object.getAttribute("height"));
  const areas = Array.from(
    interaction.querySelectorAll("qti-associable-hotspot,qti-hotspot-choice"),
  );
  for (const [i, area] of areas.entries()) {
    const coords = area.getAttribute("coords")!.split(",").map(Number);
    const rect = area.getAttribute("shape") === "rect";
    const x = rect ? (coords[0] + coords[2]) / 2 : coords[0],
      y = rect ? (coords[1] + coords[3]) / 2 : coords[1];
    const pin = doc.createElement("span");
    pin.style.cssText =
      "position:absolute;transform:translate(-50%,-50%);border:1px solid;padding:1mm;background:white;color:black;left:" +
      (x / width) * 100 +
      "%;top:" +
      (y / height) * 100 +
      "%";
    pin.textContent = String(i + 1);
    frame.appendChild(pin);
    if (key) add("div", String(i + 1) + " · " + area.getAttribute("identifier"));
  }
  for (const label of interaction.querySelectorAll("qti-gap-text,qti-gap-img")) {
    const line = add(
      "p",
      (key ? label.getAttribute("identifier") + " · " : "") +
        (label.textContent?.trim() || label.querySelector("object")?.getAttribute("alt") || "") +
        "  __________",
    );
    line.style.display = "inline-block";
    line.style.marginRight = "6mm";
  }
  if (key) {
    for (const entry of body.querySelectorAll("qti-area-map-entry"))
      add(
        "p",
        entry.getAttribute("shape") +
          " · " +
          entry.getAttribute("coords") +
          " → " +
          entry.getAttribute("mapped-value"),
      );
    for (const value of body.querySelectorAll("qti-correct-response qti-value"))
      add("div", value.textContent ?? "");
  } else if (!areas.length) add("p", "X __________    Y __________");
  return assets;
}
export async function printFigure(xml: string, key: boolean, title: string) {
  const page = window.open("", "_blank");
  if (!page) throw Error("Allow the figure print window.");
  page.opener = null;
  try {
    const assets = figurePaper(page.document, xml, key, title);
    await Promise.all(assets.map((img) => img.decode()));
    page.print();
  } catch (error) {
    page.close();
    throw error;
  }
}
