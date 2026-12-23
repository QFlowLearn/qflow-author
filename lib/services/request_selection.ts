import { sql, type SQLWrapper } from "drizzle-orm";

/** A question created inside a writing assignment enters automated pools only
 * after its exact revision has independent bank approval. Merely nominating an
 * existing question must never remove it from other instructors' pools. */
export function eligibleForAutomaticSelection(
  tenant: string,
  item: SQLWrapper,
  revision: SQLWrapper,
) {
  return sql`(
 ${item} not in (
 select d.published_question_id from question_requests req
 cross join lateral jsonb_array_elements(req.document->'slots') slot
 join draft_sessions d on d.id::text = slot->>'draft'
 where req.tenant_id=${tenant} and d.tenant_id=req.tenant_id and d.published_question_id is not null
 )
 or exists (
 select 1 from question_review_requests approval
 join question_revisions qr on qr.id=approval.revision_id
 where approval.tenant_id=${tenant} and approval.revision_id=${revision}
 and approval.state='approved' and approval.decided_by::text <> qr.provenance #>> '{event,author,id}'
 ))`;
}
