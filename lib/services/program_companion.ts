import type { RequestContext } from "../tenants.ts";
import { programsForExam } from "./program_bindings.ts";
import { db } from "../db.ts";
import { hasWorkspaceCapability } from "./workspace_authorization.ts";
import { csv } from "../program_map.ts";
import { getAssessment } from "./assessment_records.ts";
import { examIdentity } from "./post_exam_identity.ts";

export async function programCompanionCsv(
  auth: RequestContext,
  id: string,
  revision: string | null,
) {
  const exam = await getAssessment(auth, id);
  if (!exam || exam.adaptivePlan) return 404;
  if (!(await hasWorkspaceCapability(auth, "manage_members"))) {
    const plans = await programsForExam(db, auth.tenantId, id);
    if (plans.some((p) => !p.courses.some((c) => c.exam === id && c.instructor === auth.userId)))
      return 403;
  }
  const { canonical, standards } = await examIdentity(db, auth, exam);
  if (canonical !== revision) return 409;
  const rows = Object.entries(standards).flatMap(([resource, items]) =>
    items.map((s) => [
      canonical,
      resource,
      s.providerId ?? "",
      s.standardId,
      s.standardVersion ?? "",
      s.uri ?? "",
      s.code ?? "",
      s.label ?? "",
    ]),
  );
  return csv([
    ["revision", "resource", "provider", "id", "edition", "uri", "code", "label"],
    ...rows,
  ]);
}
