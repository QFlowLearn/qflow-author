export type Member = {
  itemId: string;
  revision: number;
  revisionId: string;
  title: string;
  points: number | null;
};
export type Exhibit = {
  id?: string;
  revision?: number;
  source?: string;
  kind: "text" | "code" | "table" | "image";
  label: string;
  text: string;
  src: string;
  visible: number[];
};
export type Version = {
  title: string;
  mode: "shared" | "staged";
  members: Member[];
  exhibits: Exhibit[];
  note: string;
};
export type BankGroup = { id: string; versions: Version[]; hold?: string; owner?: string };
export type Instance = {
  instance: string;
  groupId: string;
  revision: number;
  placements: string[];
};
export type Bound = Instance & { version: Version; hold?: string };
export type GroupView = {
  linked: { id: string; exam: string; revision: number }[];
  groups: BankGroup[];
  bank: Member[];
  exams: { id: string; title: string }[];
  exam?: {
    id: string;
    parts: {
      id: string;
      title: string;
      placements: {
        id: string;
        member?: Member;
        material?: Exhibit;
        revisionId?: string;
        title: string;
        target: string;
      }[];
    }[];
    targets: { id: string; title: string; count: number }[];
    instances: Instance[];
    points: number | null;
    count: number;
  };
};
export function total(ms: { points: number | null }[]) {
  return ms.some((m) => m.points === null) ? null : ms.reduce((n, m) => n + (m.points ?? 0), 0);
}
export function displayMaterial(v: Version, n: number) {
  return v.exhibits
    .filter((e) => e.visible.includes(n))
    .map(({ kind, text, label, src, id, revision }) => ({ kind, text, label, src, id, revision }));
}
function escape(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
export function embed(xml: string, g: Bound, index: number, resource: string, paper = false) {
  const v = g.version;
  const marker = [
    "qflow-group-" + g.groupId,
    g.revision,
    g.instance,
    v.mode,
    index + 1,
    v.members.length,
  ].join("_");
  const html = displayMaterial(v, index + 1)
    .map((e) => {
      const text = escape(e.text);
      const heading =
        '<p class="qflow-exhibit-' +
        e.id +
        "_" +
        e.revision +
        '"><strong>' +
        escape(e.label) +
        "</strong></p>";
      if (paper && (e.kind === "code" || e.kind === "table")) {
        const lines = text.split("\n");
        const rows =
          e.kind === "code"
            ? lines.map((l) => l.replaceAll(" ", "&#160;").replaceAll("\t", "&#160;".repeat(4)))
            : lines.slice(1).map((l) =>
                l
                  .split("\t")
                  .map((value, c) => lines[0].split("\t")[c] + " = " + value)
                  .join(" · "),
              );
        return "<p><strong>" + escape(e.label) + "</strong></p><p>" + rows.join("<br />") + "</p>";
      }
      const body =
        e.kind === "image"
          ? '<img src="' + escape(e.src) + '" alt="' + text + '" />'
          : e.kind === "code"
            ? "<pre>" + text + "</pre>"
            : e.kind === "table"
              ? "<table><tbody>" +
                text
                  .split("\n")
                  .map((line, i) => {
                    const tag = i ? "td" : "th";
                    return (
                      "<tr>" +
                      line
                        .split("\t")
                        .map((cell) => "<" + tag + ">" + cell + "</" + tag + ">")
                        .join("") +
                      "</tr>"
                    );
                  })
                  .join("") +
                "</tbody></table>"
              : "<p>" + text.replaceAll("\n", "<br />") + "</p>";
      return heading + body;
    })
    .join("");
  const body = /<qti-item-body\b[^>]*>/;
  if (!body.test(xml)) throw Error("Missing question body");
  return xml
    .replace(/(<qti-assessment-item\b[^>]*?\sidentifier=)["'][^"']*["']/, '$1"' + resource + '"')
    .replace(body, (open) => open + '<div class="' + marker + '">' + html + "</div>");
}
export function groupResource(g: Instance, index: number) {
  return "group-" + g.instance + "-" + (index + 1);
}
export function exposure(a: Version, b: Version) {
  const material = new Set(
    a.exhibits.filter((e) => e.visible.length).map((e) => e.src || e.text.trim()),
  );
  return {
    questions: b.members.filter((m) => a.members.some((x) => x.itemId === m.itemId)).length,
    exhibits: b.exhibits.filter((e) => e.visible.length && material.has(e.src || e.text.trim()))
      .length,
  };
}
