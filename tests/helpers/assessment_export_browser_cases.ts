/** Fresh preflight response cases for the localized export browser workflow. */
export function createAssessmentExportBrowserCases() {
  const items = [
    {
      _tag: "Preserved",
      itemId: "item-preserved",
      itemIdentifier: "ITEM-P",
      title: "AUTHORED-PRESERVED <>&Ω",
      fidelity: "exact",
      affectedPaths: [],
      diagnosticCodes: [],
      mappings: [
        {
          index: 0,
          sourceInteraction: "choice",
          emittedInteraction: "response_lid",
          fidelity: "exact",
          scoring: "automatic",
          sourceScoring: "automatic",
          affectedPaths: [],
          diagnosticCodes: [],
        },
      ],
    },
    {
      _tag: "Transformed",
      itemId: "item-transformed",
      itemIdentifier: "ITEM-T",
      title: "AUTHORED-TRANSFORMED",
      fidelity: "normalized",
      affectedPaths: ["body"],
      diagnosticCodes: [],
      mappings: [
        {
          index: 0,
          sourceInteraction: "match",
          emittedInteraction: "choice",
          fidelity: "normalized",
          scoring: "automatic",
          sourceScoring: "automatic",
          affectedPaths: [],
          diagnosticCodes: [],
        },
      ],
    },
    {
      _tag: "Warning",
      itemId: "item-warning",
      itemIdentifier: "ITEM-<>&Ω",
      title: '<span data-export-injection-title="1">AUTHORED-WARNING</span>',
      fidelity: "lossy",
      affectedPaths: ["score"],
      diagnosticCodes: ["unknown.future_code"],
      mappings: [
        {
          index: 0,
          sourceInteraction: "choice",
          emittedInteraction: "essay",
          fidelity: "lossy",
          scoring: "manual",
          sourceScoring: "automatic",
          fallback: 'fallback <span data-export-injection-fallback="1">AUTHORED-FALLBACK</span>',
          affectedPaths: [],
          diagnosticCodes: [],
        },
      ],
    },
    {
      _tag: "Blocked",
      itemId: "item-blocked",
      itemIdentifier: "ITEM-B",
      title: "AUTHORED-BLOCKED",
      fidelity: "unresolved",
      affectedPaths: ["interaction"],
      diagnosticCodes: [],
      mappings: [
        {
          index: 0,
          sourceInteraction: "gap",
          emittedInteraction: "unknown",
          fidelity: "lossy",
          scoring: "unscored",
          sourceScoring: "manual-or-unscored",
          affectedPaths: [],
          diagnosticCodes: [],
        },
      ],
    },
  ];
  const warning = {
    preflight: {
      _tag: "Evaluated",
      preflightId: "a".repeat(64),
      destinationId: "moodle",
      targetContractId: "moodle-xml@1",
      overallOutcome: "warning",
      items,
      packageDiagnosticCodes: [
        "qflow.preflight.asset_resolution_failed",
        "qflow.export.adaptive_sequence_omitted",
        "qflow.export.part_instructions_omitted",
        "qflow.export.standalone_text_omitted",
        "qflow.export.standalone_image_omitted",
        "qflow.export.standalone_video_omitted",
        "qflow.export.standalone_video_link_omitted",

        "qflow.export.part_feedback_omitted",
        "qflow.export.part_navigation_omitted",
        "qflow.export.part_submission_omitted",
        "qflow.export.part_time_limits_omitted",
        "qflow.export.part_structure_omitted",
        "future.code",
      ],
      warningCodes: ["future.code"],
      acknowledgementToken: "b".repeat(64),
      repairs: [
        {
          _tag: "AcceptManualScoring",
          id: "accept-manual-scoring",
          affectedItemIds: ["item-1"],
          label: "Accept manual scoring",
          consequence: "Automatic scoring becomes manual.",
        },
        {
          _tag: "AcceptDiagnosedFallbacks",
          id: "accept-diagnosed-fallbacks",
          affectedItemIds: ["item-1", "item-2"],
          label: "Accept diagnosed fallbacks",
          consequence: "Affected responses use destination fallbacks.",
        },
      ],
      artifact: {
        filename: "assessment.zip",
        mediaType: "application/zip",
        byteLength: 1024 * 1024,
      },
    },
  };
  const preflightModes = [
    "PreflightStale",
    "not_found",
    "FutureFailure",
    "invalid-code",
    "invalid-success",
  ] as const;
  const packageModes = [
    "PreflightStale",
    "PreflightBlocked",
    "WarningsNotAcknowledged",
    "not_found",
    "FuturePackageFailure",
    "invalid-package",
  ] as const;
  return { items, warning, preflightModes, packageModes };
}
