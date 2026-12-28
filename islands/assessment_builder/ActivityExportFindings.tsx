import { useI18n } from "../../lib/i18n/context.tsx";
import AccessExportFindings from "./AccessExportFindings.tsx";
export function ActivityExportFindings({
  assessmentId,
  codes,
}: {
  assessmentId: string;
  codes: readonly string[];
}) {
  const i18n = useI18n();
  return (
    <>
      {" "}
      {codes.some((c) => c.startsWith("qflow.export.teams_")) && (
        <a class="link" href={"/items/teams?exam=" + assessmentId}>
          {i18n.t("items.teams.export")}
        </a>
      )}
      {codes.includes("qflow.export.figure_tools") && <p>{i18n.t("items.figure.export")}</p>}
      <AccessExportFindings assessmentId={assessmentId} codes={codes} />
      {codes.some((code) => code.includes("follow_up_requires_deliver")) && (
        <p>{i18n.t("items.standard.taskexport")}</p>
      )}
      {codes.some((code) => code.includes("_standard")) && (
        <a class="link" href={"/items/standard?exam=" + assessmentId}>
          {i18n.t("assessments.standard.export")}
        </a>
      )}
      {codes.includes("qflow.export.shared_material_inline") && (
        <p>{i18n.t("assessments.group.export")}</p>
      )}
    </>
  );
}
