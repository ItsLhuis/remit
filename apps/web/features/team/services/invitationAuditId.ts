import { createHash } from "node:crypto"

// How an audit entry names an invitation. The id itself is the bearer credential of
// `/invite/[invitationId]`, and `audit_logs` is readable by anyone with database access; its
// digest is not a credential and still ties every entry about one invitation together. Better Auth
// mints the id with `randomUUID()` (`lib/auth/index.ts`), so the digest cannot be reversed by
// guessing.
export function toInvitationAuditId(invitationId: string): string {
  return createHash("sha256").update(invitationId, "utf8").digest("hex")
}
