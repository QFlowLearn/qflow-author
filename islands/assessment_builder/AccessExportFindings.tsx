import { useI18n } from "../../lib/i18n/context.tsx";

function message(code: string) {
  switch (code.split(".")[2]) {
    case "pending":
      return "pendingExport";
    case "preserved":
      return "preserved";
    case "transformed":
      return "transformed";
    case "omitted":
      return "omitted";
    default:
      return "unverified";
  }
}

export default function AccessExportFindings({
  assessmentId,
  codes,
}: {
  assessmentId: string;
  codes: readonly string[];
}) {
  const i18n = useI18n();
  const messages = new Set(codes.filter((code) => code.startsWith("qflow.access.")).map(message));
  if (!messages.size) return null;
  return (
    <div class="space-y-1">
      <a class="link" href={"/assessments/" + assessmentId + "?tool=assessment-plan#access-review"}>
        {i18n.t("imports.access.open")}
      </a>
      {Array.from(messages, (key) => (
        <p key={key}>{i18n.t("imports.access." + key)}</p>
      ))}
    </div>
  );
}
