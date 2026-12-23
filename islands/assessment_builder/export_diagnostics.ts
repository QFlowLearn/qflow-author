import type { I18n } from "../../lib/i18n/messages.ts";

export function diagnosticExplanation(i18n: I18n, code: string): string | null {
  switch (code) {
    case "qflow.requirement.automatic_scoring_lost":
      return i18n.t("delivery.diagnostic.automaticScoringLost");
    case "qflow.requirement.interaction_not_preserved":
      return i18n.t("delivery.diagnostic.interactionChanged");
    case "qflow.preflight.item_report_missing":
      return i18n.t("delivery.diagnostic.itemReportMissing");
    case "qflow.preflight.source_interaction_missing":
      return i18n.t("delivery.diagnostic.sourceInteractionMissing");
    case "qflow.preflight.canonical_validation_failed":
      return i18n.t("delivery.diagnostic.validationFailed");
    case "qflow.preflight.asset_resolution_failed":
      return i18n.t("delivery.diagnostic.assetResolutionFailed");
    case "qflow.export.adaptive_sequence_omitted":
      return i18n.t("delivery.diagnostic.adaptiveSequenceOmitted");
    case "qflow.export.stale_organization_omitted":
      return i18n.t("delivery.diagnostic.staleOrganizationOmitted");
    case "qflow.export.standalone_text_omitted":
      return i18n.t("delivery.diagnostic.standaloneTextOmitted");
    case "qflow.export.standalone_image_omitted":
      return i18n.t("delivery.diagnostic.standaloneImageOmitted");
    case "qflow.export.standalone_video_omitted":
      return i18n.t("delivery.diagnostic.standaloneVideoOmitted");
    case "qflow.export.standalone_video_link_omitted":
      return i18n.t("delivery.diagnostic.standaloneVideoLinkOmitted");
    case "qflow.export.part_instructions_omitted":
      return i18n.t("delivery.diagnostic.partInstructionsOmitted");
    case "qflow.export.answer_feedback_omitted":
      return i18n.t("delivery.diagnostic.answerFeedbackOmitted");
    case "qflow.export.part_answer_feedback_release_omitted":
      return i18n.t("delivery.diagnostic.answerFeedbackReleaseOmitted");
    case "qflow.export.part_feedback_omitted":
      return i18n.t("delivery.diagnostic.partFeedbackOmitted");
    case "qflow.export.part_navigation_omitted":
      return i18n.t("delivery.diagnostic.partNavigationOmitted");
    case "qflow.export.part_submission_omitted":
      return i18n.t("delivery.diagnostic.partSubmissionOmitted");
    case "qflow.export.part_time_limits_omitted":
      return i18n.t("delivery.diagnostic.partTimeLimitsOmitted");
    case "qflow.export.part_structure_omitted":
      return i18n.t("delivery.diagnostic.partStructureOmitted");
    case "qflow.preflight.target_conversion_failed":
      return i18n.t("delivery.diagnostic.targetConversionFailed");
    case "profile_release_evidence.not_recorded":
      return i18n.t("delivery.diagnostic.profileEvidenceMissing");
    case "product_import_evidence.not_recorded":
      return i18n.t("delivery.diagnostic.productEvidenceMissing");
    case "qti3_conformance.not_run":
      return i18n.t("delivery.diagnostic.conformanceNotRun");
    default:
      return null;
  }
}
