# Course migration pilot

For shared banks, renamed exports and signed practice results, follow the [department migration guide](department-migration.md) after setup. Apply migration 0099 before using department features.

Apply migration 0097 before serving this version of Author. Use a workspace account with content management access.

1. In the bank, choose the destination collection and import the source files together. Use a supported recovery format. Keep the original exports. If intake cannot identify a format, request a supported export from the originating system. A file that never entered analysis contributes no question count. Check failed files and package warnings alongside the item totals.
2. Open **Batch progress** from import review. Choose **Start a course pilot** before committing any source. Enter a stable course code, category and tag crosswalk, framework editions and responsible member. A verified course mapping can prefill the next pilot in this collection. These fields document responsibility and intended alignment. Apply actual tags in question review and manage formal alignments through the workspace’s frameworks. Selecting a steward does not change access, authorship or ownership.
3. Download the JSON reconciliation for the dry run. It includes every analyzed row, package status, adapter, counts, warnings, asset paths and checksums. Keep the manifest private. Original files remain in restricted import storage. Use the run report to retrieve them.
4. Under **All sources**, filter by cause and inspect source evidence beside the converted question. Check scoring, linked exhibits, media descriptions and explanations in preview. Review package warnings for any lost sequencing. Keep usable static content when intentional. Never approve a scoring change just to clear a warning.
5. Accept usable questions in review. For a repeat, select the exact previous revision or accept a separate copy with a reason. Defer a missing key or exclude an unwanted question with a reason. These decisions skip the row during ordinary approval. Deferred rows remain outstanding in the manifest. Import a corrected export in a new batch to revisit them.
6. Assign a reviewer, submit and approve each run with new questions, then import its accepted selection. A run containing only reuse or exclusions needs no new bank commit. Download the reconciled manifest again for destination question and revision IDs.
7. Build a small assessment in Author from the exact imported or reused revisions. Include partial credit and media when present. Set feedback release explicitly, pin the questions and publish normally to Deliver. Only published QTI 3 packages with matching package digests and all revisions in this pilot appear in the verification form.
8. Run practice attempts with all answers correct, all incorrect and a known partial response. Check the maximum and earned points in Deliver, accessible media, linked exhibits and visibility of keys and explanations. Record attempt references without personal data or access tokens. Sign-off is a staff observation. Author checks the publication and entered scores. Deliver owns the attempts. Investigate any discrepancy before expanding the migration.

## Reading the ledger

The three conversion outcomes partition the input rows. Duplicate flags, repeat status and review decisions are separate. For example, five unchanged rows deliberately linked to one revision count as five reused inputs and zero new bank records. Match within the same workspace, course and destination using the source filename and identifier. Keep filenames stable. A renamed export can appear new. Exact self-contained QTI identities can also flag candidates across identifiers. Similar stems never authorize reuse. A local edit prevents linking to a stale revision. Earlier revisions are never overwritten.

## Withdrawal

Choose **Withdraw unused pilot** before starting any bank commit. This closes the review and prevents foreground and queued imports. The original artifacts and decision record remain available. Once import has started, keep the pilot as provenance. Remove unwanted collection memberships through normal bank management and retain revisions pinned by published exams. Withdrawal never deletes questions, attempts or exam history.

## Verification

Run `pnpm test tests/migration_pilot_test.ts` with the local QA database configured. To include the signed handoff and browser attempts, run isolated local Deliver dev servers on loopback ports 8787 and 5173. Set `QFLOW_HARBOR_TEST_PILOT=1` and supply the local test bindings `QFLOW_HARBOR_TEST_ADMIN_KEY`, `QFLOW_HARBOR_TEST_SIGNING_SECRET`, `QFLOW_HARBOR_TEST_RUNNER_KEY` and `QFLOW_HARBOR_TEST_TENANT_ID`. This creates a local tenant mapping, published exam and practice attempts. Use disposable local state.

A local Node 26 run reconciled and streamed 48,290 generated inventory rows in 58 ms. The JSON measured 24,544,708 bytes and observed heap growth was about 27 MiB. This measures the reconciliation and export step after generation, excluding database reads, source parsing, browser downloads and peak memory. The test checks 46,821 ready, 1,104 converted and 365 requiring decisions, including the last row.
