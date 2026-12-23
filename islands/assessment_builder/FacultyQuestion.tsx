import { GroupStimuli } from "./GroupStimuli.tsx";
import { EvidenceSummary } from "./EvidenceSummary.tsx";
import SafeHtml from "../../components/ui/SafeHtml.tsx";
import { useI18n } from "../../lib/i18n/context.tsx";
import { sanitizeInlineHtml } from "../../lib/sanitize.ts";
import AssessmentContentBlock from "../../components/ui/AssessmentContentBlock.tsx";
import { type ReviewForm, type ReviewSection, type ReviewSlot } from "../../lib/exam_review.ts";
import BankQuestionPreview, { type BankPreviewContext } from "./BankQuestionPreview.tsx";
import { targetLabel } from "./BankQuestionChooser.tsx";
import { coverage, labels, locationLabel } from "./FacultyPlan.tsx";
import { formatPoints } from "./MakeupReport.tsx";

function Section({
  form,
  section,
  slot,
}: {
  form: ReviewForm;
  section: ReviewSection;
  slot?: ReviewSlot;
}) {
  const i = useI18n(),
    t = labels(i);
  const { options: o } = section;
  const mode = (key: string) => i.t("assessments.arrange.modal." + key);
  const slots = form.slots.filter((s) => s.partId === section.id);
  return (
    <section class="space-y-2">
      <h4 class="font-semibold">{section.title}</h4>
      <p>
        {[
          mode("navigation") + " · " + mode(o.navigationMode ?? "nonlinear"),
          mode("submission") + " · " + mode(o.submissionMode ?? "individual"),
          o.answerFeedbackRelease &&
            i.t(
              o.answerFeedbackRelease === "never"
                ? "assessments.partSettings.feedbackNever"
                : "assessments.partSettings.feedbackAfterSubmit",
            ),
          o.timeLimits &&
            [o.timeLimits.minTime ?? 0, o.timeLimits.maxTime ?? "∞"].join("–") + " " + t("seconds"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {o.shuffleQuestions && <p class="font-medium">{t("shuffle")}</p>}
      {o.instructionsHtml && <SafeHtml html={sanitizeInlineHtml(o.instructionsHtml)} />}
      {!slot &&
        o.feedback?.map((f) => (
          <details key={f.id}>
            <summary>
              {mode("feedback")} · {f.outcomeIdentifier}
            </summary>
            <SafeHtml html={sanitizeInlineHtml(f.html)} />
          </details>
        ))}
      {section.content
        .filter((c) => !slot || c.before <= slots.indexOf(slot))
        .map(({ anchor, before }) => (
          <AssessmentContentBlock
            key={anchor.id}
            content={anchor.content}
            label={slots[before] ? "→ " + locationLabel(form, slots[before].id, i) : section.title}
          />
        ))}
      {!slot && (
        <ol>
          {slots.map((s) => (
            <li key={s.id}>
              {locationLabel(form, s.id, i)} · {s.title} · v{s.revision} {s.fixed && t("fixed")}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
export function FacultyQuestion({
  bank,
  form,
  slot,
  reveal,
}: {
  bank: BankPreviewContext;
  form: ReviewForm;
  slot?: ReviewSlot;
  reveal: boolean;
}) {
  const i = useI18n(),
    t = labels(i);
  const target = coverage(form)?.targets.find((x) => x.id === slot?.targetId);
  return (
    <div class="min-w-0 space-y-3">
      {form.sections
        .filter((x) => !slot || x.id === slot.partId)
        .map((section) => (
          <Section key={section.id} form={form} section={section} slot={slot} />
        ))}
      {slot && (
        <>
          <p>
            {locationLabel(form, slot.id, i)} · v{slot.revision} {slot.fixed && t("fixed")}
          </p>
          {slot.group && (
            <p>
              {slot.group.title} · r{slot.group.revision}
            </p>
          )}
          {slot.stimuli && <GroupStimuli items={slot.stimuli} />}
          <BankQuestionPreview
            key={slot.revisionId}
            payload={bank.payload}
            playerCatalog={bank.playerCatalog}
            itemId={slot.itemId}
            revision={slot.revision}
            hideAnswer={!reveal}
          />
          {reveal && (
            <div class="space-y-1 border-l-2 border-primary pl-3">
              <p>
                {t("points")} · {formatPoints(i, slot.points)} · {t(slot.scoring)}
              </p>
              <p>{target ? targetLabel(i, target) : "—"}</p>
              <p>
                {t(
                  slot.bank === "independent_review"
                    ? "independent"
                    : slot.bank === "self_review"
                      ? "self"
                      : "none",
                )}{" "}
                · <EvidenceSummary item={slot.itemId} revision={slot.revision} />
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
