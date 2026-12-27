# Accessibility review for fixed exams

Save the exam, open the assessment plan and choose **Accessibility review**. Review is opt-in. Opening the panel does not change the exam. Once a proposal is saved, publication to Deliver requires independent decisions for the complete current form and a verified native package. Existing exams without a review retain the existing publication path. The panel does not qualify adaptive sequences.

## Review a chart

1. Select Deliver and search for the exhibit heading. Select a placement. The related list identifies other uses of the same question or exhibit. Each has its own purpose and decision.
2. Inspect the original and choose **Replace descriptions here**. Describe the axes and paste spreadsheet rows with a header, including units. Keep the reasoning for the student. Mark an image decorative only when removing it leaves all assessed evidence intact.
3. Use **Student preview** to check reading order. Switch placements to compare stages. Only the selected placement is mounted. The preview is a content projection with illustrative response controls. Check actual operation, formulas, released feedback and media in the destination player. Automated clues cannot establish educational equivalence.
4. Record the rationale and assign an independent workspace reviewer. Share the saved exam link ending in `?tool=assessment-plan#access-review`. The reviewer checks the proposal and attests to the evidence and skill before approving. The exam creator, proposer and question author cannot approve their own material. If faculty review exists, the reviewer needs to participate in it.
5. For a listening exercise, refer the decision to the owner of an alternate form. Record the form reference and expiry. This leaves the ordinary sitting blocked. A documented exception for a manual judgment expires at the end of the chosen UTC date. Neither choice adds a transcript.
6. Repeat for print and other destinations. Changes to content, presentation, stage or placement reopen affected decisions. A copy supplies alternative drafts without signatures or staff notes. The makeup comparison checks the placement decision when retaining reuse judgments.

## Release and repair

Apply migration 0098 before deploying Author. Deploy Deliver with the version 1 accessibleForm capability before publishing reviewed forms. Author checks package evidence and includes the edition and ZIP digest in the signed handoff. Deliver compares the fetched bytes before import. For a mismatch, regenerate the export from the reviewed form and start a fresh publication.

The export receipt records verification, missing media, omitted alternatives, transformations and pending destination checks. Resolve any warning in the destination or supply a separate approved accessible copy. Acknowledgement permits a reduced download. It cannot substitute for the reviewed Deliver package. Paper uses labeled rows. Check the student PDF against the original, including page breaks, data and headings. Paper still requires a supported print image format such as PNG or JPEG.

## Browser evidence

The Author browser tests cover English keyboard authoring at 390 CSS pixels, Spanish review at 320 pixels and a 100-question faculty review at 320 pixels. The staged chart test checks original and proposed content, keyboard approval and exclusion of private notes and later material. The first shared-source check missed the second placement because the questions used different revisions. Grouping now includes exhibit revisions and the transaction test checks both placements after a replacement.

The paper browser test uses a separate supported PNG. A reviewer approves a width and height table for that placement. The test opens the finalized student PDF, extracts its text, checks the labeled values and checks that the private rationale and marking guidance did not transfer. The staged SVG is for online delivery.

## Reviewed quarterly chart

The synthetic Author fixture in Deliver at `tests/fixtures/qti/reviewed-chart.zip.b64` is the original six-question package from the Author #11 transaction test. The recorded edition is `73356253e0d892bc87d25cd65ded8fb903316cfa7ca935ef2ac476f5fa8b777e`. The ZIP SHA-256 is `1cc076cbbdecc0b5cf542dda011f65bb14733c3ddc15faf48365e34137a97f84`. Fresh runs generate new IDs and approvals.

Local Chromium 159.0.8154.6, Playwright 1.65.2, 320 CSS pixels, forced colors, keyboard, no screen reader. The Deliver question-groups browser suite imported the ZIP through the local package endpoint. Questions 4 and 5 showed USD 42 and 68. Revised figures were absent from the visible page, accessibility snapshot and captured JSON. Question 6 revealed 91 and 82 after both commitments. Previous returned to question 3, skipping locked answers. The test waits for the submit control to become enabled before committing. Signed handoff tests separately reject a changed package, extra review fields and reuse of a publication ID for another edition.

Independent evaluation remains open. Repeat with NVDA on Windows and VoiceOver on macOS at 200% and 400% browser zoom. Record OS, browser, AT versions, package digest, focus order, spoken column headers and values, commitment announcement, recovery after reload, observed barriers, fixes and retest results. No conformance claim.

For Author, repeat the same independent screen-reader runs in English and Spanish. Verify the search results, placement focus, validation and caret recovery, the two preview headings, table navigation, destination selection, the approval announcement and return to the source editor. Record browser zoom separately from viewport size.
