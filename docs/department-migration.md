# Department migration

Use one recovery batch per course and extract. The department register records the faculty decision about which course baseline to use. It never changes student assignments, enrollment, published exams or LMS links. Keep the source available through the rehearsal.

## Start with evidence

Obtain written authorization and a de-identified export of the bank, exams, category hierarchy, linked exhibits and historical summaries. Record the exporter version, stable identifiers, population, expected counts and missing fields. Keep originals, answer sheets and downloaded manifests in restricted institutional storage. Never attach them to a public issue. Exclude student transcripts, names, credentials and launch URLs.

Use the [course pilot](course-migration-pilot.md) through **Start a course pilot**. Use the same workspace and destination collection for courses sharing questions. In **Set up department migration**, supply the department, source system, version, stable identifier field and extent. Keep department, course and source spelling consistent. The identifier field documents what the adapter reads. An arbitrary column name cannot reconfigure a parser.

Upload an optional JSON mapping file. An example for a partial extract follows.

```json
{
  "fields": { "points": "MAXSCORE", "authorship": "creator" },
  "paths": { "BIO-1": "Sciences / Biology / Cells" },
  "objectives": { "BIO-1": "Outcomes 2026 / B / B.1" },
  "aliases": { "spring.zip#cell": "BIO-1" },
  "exams": [
    {
      "name": "Midterm",
      "members": ["BIO-1"],
      "settings": { "pool": "fixed", "release": "after-submit" }
    }
  ],
  "history": [
    {
      "id": "BIO-1",
      "source": "2025 export",
      "metric": "facility",
      "population": "Spring section B",
      "date": "2025-05-12",
      "denominator": 64,
      "revision": "4",
      "value": 0.75
    }
  ],
  "losses": [
    {
      "field": "feedback",
      "detail": "Release rule missing",
      "repair": "Check the source and configure release on the practice exam"
    }
  ],
  "retired": [],
  "files": []
}
```

A frozen template contributes fields, paths and objectives. Supplied maps replace those maps in full. Repeat file-specific aliases for a renamed export if the underlying identifiers need translation. Use distinct aliases for collisions. Keep historical statistics separate from live results. Course associations and hierarchy mappings are reconciliation records. Apply formal tags, owners and framework alignment in bank review.

List an unparsed file as `{"name":"other.dat","reason":"Request a supported export"}` in files. Its row count is unknown. Obtain a corrected batch before switching. Missing points, authorship and history have follow-up requests in the manifest. For losses use order, pools, points, partial, equivalence, feedback, media, descriptions or stages. Include resolution evidence in `resolution` or enter it when signing.

## Compare and freeze

Review the source and converted question together. Compare the package stages, ordered memberships, exam settings and impacted assessments. Confirm draw rules, equivalent answers, timing, accessible media, link destinations and feedback visually against the original. Checkboxes record staff judgments. Automated checks cover the converted content, associated media and observed results for the pinned sample.

Use **Link identical revisions** per file for eligible matches. All assets in a package contribute to the comparison, so replacing one exhibit can require review of several rows. A changed key or local edit requires review. Keep intentional variants separate. Defer missing material or exclude retired questions with reasons. Commit accepted new rows through ordinary approval. Freeze the reconciled baseline. A subsequent extract compares against the latest earlier frozen, non-withdrawn batch for this course and source. Omitted rows carry forward even in complete extracts. Only list absent, previously mapped identifiers in retired. Retirement applies to the course register only.

## Verify and switch

Publish a fixed-order, pinned practice exam from this batch, including every changed revision. Configure release explicitly. Use the signed Author to Deliver connection with an active tenant link, QFLOW_DELIVERY_STATE_URL and QFLOW_DELIVERY_SIGNING_SECRET. Ask another reviewer to prepare the expected values independently from the original. Enter the responses in separate Deliver previews. Add the practice reference from each results page to the JSON answer sheet. The following example uses one two-point question.

```json
[
  {
    "label": "full",
    "attempt": "ref-1",
    "total": 2,
    "items": [{ "answered": true, "score": 2, "explanation": "Both answers apply." }]
  },
  {
    "label": "incorrect",
    "attempt": "ref-2",
    "total": 0,
    "items": [{ "answered": true, "score": 0, "explanation": null }]
  },
  {
    "label": "blank",
    "attempt": "ref-3",
    "total": 0,
    "items": [{ "answered": false, "score": 0, "explanation": null }]
  },
  {
    "label": "partial",
    "attempt": "ref-4",
    "total": 1,
    "items": [{ "answered": true, "score": 1, "explanation": null }]
  },
  {
    "label": "corrected",
    "attempt": "ref-5",
    "total": 2,
    "items": [{ "answered": true, "score": 2, "explanation": "Both answers apply." }]
  }
]
```

Use one item per position. Include the exact visible explanation text or null when withheld. The signed lookup verifies final submitted answers by response presence and score, publication identity, order, maxima, totals and normalized explanation hashes. The reviewer attests to the correction sequence. It does not capture typed answers. Corrected cases are required for changed revisions and partial credit for applicable items. Never use a student attempt.

Upload the sheet under **Course cutover**, verify, complete the comparisons, record repair evidence, faculty minutes and the reason, then sign. Download the department reconciliation. Each course switches separately. Compare active totals against the input ledger and investigate pending, deferred and excluded rows with the steward.

## Recovery and independent rehearsal

Restore the current course to return to its previous accepted register entry or to the original source if none remains. Other courses stay in place. Withdraw unused batches to close review. Retain committed imports as provenance and remove unused collection memberships through bank management after checking references. Preserve published revisions and student results. Coordinate any LMS link changes separately.

Have a second operator repeat the rehearsal in an isolated workspace using the originals, manifest and independent sheet. Compare source identifiers, checksums, dispositions, exception counts, changed exam memberships and released explanations. Record elapsed seconds from setup to decision, operator, faculty minutes, unsupported fields and discrepancies. Review restore and withdrawal before authorizing production.

The public tests use synthetic examples. An authorized institutional export, independent answer sheet and second-operator timing remain field checks. Confirm the first unsupported format with a real sample before implementing or certifying an adapter. Run `pnpm test tests/department_move_test.ts tests/migration_pilot_test.ts` with the local QA database. The [pilot verification instructions](course-migration-pilot.md#verification) enable the live loopback test.
