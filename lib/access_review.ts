export const accessTargets = [
  "Deliver",
  "printable-pack",
  "canvas-classic",
  "canvas-new-quizzes",
  "blackboard-question-banks",
  "brightspace-course-import",
  "moodle",
  "qti22-standard",
  "qti21-standard",
  "qti12-standard",
] as const;
export type AccessTarget = (typeof accessTargets)[number];
export type Finding = {
  level: "error" | "warning" | "manual" | "untested";
  code: string;
  detail: string;
};
export type Alternative = { index: number; alt: string; table: string; decorative: boolean };
export type Resolution = {
  mode: "confirm" | "replace" | "exception" | "alternate";
  images: Alternative[];
  note: string;
  owner: string;
  expires: string;
};
export type AccessEvent = {
  id: string;
  slot: string;
  fingerprint: string;
  target: AccessTarget;
  resolution: Resolution;
  author: string;
  reviewer: string;
  at: string;
  signed?: string;
};
export type Candidate = { slot: string; target: AccessTarget; images: Alternative[] };
export type AccessBook = { events: AccessEvent[]; candidates?: Candidate[] };
export type PreviewBlock = {
  response?: "radio" | "checkbox" | "text";
  text: string;
  image?: string;
  index?: number;
  table?: string[][];
};
export type AccessSlot = {
  id: string;
  label: string;
  section: string;
  source: string;
  fingerprint: string;
  exhibits?: string[];
  stage?: number;
  resource?: string;
  item?: string;
  release: string;
  feedback?: PreviewBlock[][];
  blocks: PreviewBlock[];
  findings: Finding[];
};
export type ReviewRow = AccessSlot & {
  status: "open" | "stale" | "waiting" | "approved" | "expired";
  candidate?: Alternative[];
  decision?: AccessEvent;
  related: string[];
};
export type AccessView = {
  rows: ReviewRow[];
  target: AccessTarget;
  user: string;
  members: Record<string, string>;
  edition: string;
  ready: boolean;
};

export function unsafeDescription(text: string) {
  return /\b(?:correct (?:answer|option|choice)|answer (?:is|key)|respuesta correcta|opción correcta|rätt svar)\b/i.test(
    text,
  );
}
export function filename(text: string) {
  return /^\s*\S+\.(?:png|gif|jpg|jpeg|svg|webp|bmp)\s*$/i.test(text);
}
export function validResolution(
  input: unknown,
  slot: AccessSlot,
  now: string,
): Resolution | undefined {
  if (!input || typeof input !== "object") return;
  const { mode, images, note, owner, expires } = input as Resolution;
  if (
    !["confirm", "replace", "exception", "alternate"].includes(mode) ||
    ![note, owner, expires].every((s) => typeof s === "string" && s.length <= 1200) ||
    !Array.isArray(images) ||
    !note.trim()
  )
    return;
  if (
    (mode === "alternate" || mode === "exception") &&
    (!owner.trim() ||
      !/^\d{4}-\d\d-\d\d$/.test(expires) ||
      !Number.isFinite(Date.parse(expires)) ||
      new Date(expires).toISOString().slice(0, 10) !== expires ||
      expires < now.slice(0, 10))
  )
    return;
  const originals = slot.blocks.filter((b) => b.index !== undefined);
  const edits: Alternative[] = [];
  if (mode === "replace") {
    if (!originals.length || images.length !== originals.length) return;
    for (const [index, image] of images.entries()) {
      if (
        !image ||
        image.index !== index ||
        typeof image.decorative !== "boolean" ||
        typeof image.alt !== "string" ||
        typeof image.table !== "string"
      )
        return;
      const { decorative } = image,
        alt = image.alt.trim(),
        table = image.table.trim();
      if (decorative ? alt || table : !alt || filename(alt) || unsafeDescription(alt)) return;
      if (
        alt.length > 750 ||
        table.length > 12000 ||
        unsafeDescription(table) ||
        Array.from(alt + table).some((c) => c.charCodeAt(0) < 32 && !"\t\r\n".includes(c))
      )
        return;
      if (table) {
        const rows = table.split(/\r?\n/).map((s) => s.split("\t"));
        if (
          rows.length < 2 ||
          rows[0].length < 2 ||
          rows.some((r) => r.length !== rows[0].length || r.some((c) => !c.trim()))
        )
          return;
      }
      edits.push({ index, alt, table, decorative });
    }
  }
  if (slot.findings.some((f) => f.level === "untested") && mode !== "alternate") return;
  if (
    slot.findings.some((f) => f.level === "error" && !(mode === "replace" && f.code === "image")) &&
    mode !== "alternate"
  )
    return;
  return {
    mode,
    images: edits,
    note: note.trim(),
    owner: owner.trim(),
    expires: mode === "replace" || mode === "confirm" ? "" : expires,
  };
}
export function assess(
  slot: AccessSlot,
  target: AccessTarget,
  book: AccessBook,
  today: string,
): ReviewRow {
  const decision = book.events.findLast((e) => e.slot === slot.id && e.target === target);
  const status = !decision
    ? "open"
    : decision.fingerprint !== slot.fingerprint
      ? "stale"
      : decision.resolution.expires && decision.resolution.expires < today
        ? "expired"
        : decision.signed
          ? "approved"
          : "waiting";
  const candidate = book.candidates?.find((c) => c.slot === slot.id && c.target === target)?.images;
  return { ...slot, status, decision, candidate, related: [] };
}
