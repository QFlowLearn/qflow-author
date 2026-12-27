import { and, eq } from "drizzle-orm";
import { db } from "../db.ts";
import { assessmentDeliveryPublishAttempts as attempts } from "../db/schema.ts";
import { parseDeliveryPublishResponsePayload } from "../delivery_publish.ts";
import { hasCapability } from "../roles.ts";
import { getMembershipRole } from "./memberships.ts";

// A publication is historical evidence. A publisher's old role is never current authority.
export async function campusVerificationFor(
  workspace: string,
  publication: string,
  user: string | null,
) {
  const [row] = await db
    .select({
      assessment: attempts.assessmentId,
      response: attempts.response,
      receipt: attempts.exportReceiptId,
    })
    .from(attempts)
    .where(
      and(
        eq(attempts.tenantId, workspace),
        eq(attempts.id, publication.slice(6)),
        eq(attempts.phase, "published"),
      ),
    )
    .limit(1);
  if (!row) return null;
  const result = parseDeliveryPublishResponsePayload(row.response, publication);
  if (!result || result.publishId !== publication) return null;
  const role = user ? await getMembershipRole(user, workspace) : null;
  return {
    workspace,
    publication,
    user,
    assessment: row.assessment,
    receipt: row.receipt,
    version: result.version.assessmentVersionId,
    role,
    canTeach: !!role && hasCapability(role, "manage_content"),
  };
}
