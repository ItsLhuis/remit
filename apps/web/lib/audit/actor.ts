import { type JobName } from "@/lib/jobs"

// How a password sign-in proved itself. Written only on the sign-in events: an ordinary signed-in
// action records no method until the session carries the one it was established with.
export type AuditSignInMethod = "password" | "password_totp" | "password_backup_code"

export type AuditAuthMethod =
  | AuditSignInMethod
  | "api_token"
  | "none"
  | "provider_signature"
  | "link"
  | "link_otp"
  | "host_shell"

// The principals a row can name today. `audit_actor_type` also reserves `contact`, `service`,
// `scim` and `operator`, which no writer records yet, so this union admits none of them.
//
// Every id here is an id and never a credential: `sessionId` is Better Auth's `sessions.id`, never
// the session token, and a `public_link` actor is the row that holds the link's token, never the
// token itself, which is a bearer credential for as long as the link is live.
export type AuditActor =
  | {
      type: "user"
      userId: string
      sessionId: string | null
      roles: readonly string[] | null
      authMethod: AuditSignInMethod | null
    }
  | {
      type: "api_token"
      tokenId: string
      // The token's `created_by_user_id`: a token acts with its creator's authority, so the row
      // names both the credential that called and the person it called for.
      createdByUserId: string
      roles: readonly string[] | null
    }
  | {
      type: "system"
      // A job name (`invoice.overdue.sweep`) or an integration (`stripe.webhook`).
      name: string
      // The user who asked for the work, when the job's own row names one
      // (`data_exports.requested_by_user_id`).
      onBehalfOfUserId: string | null
      authMethod: "none" | "provider_signature"
    }
  | {
      type: "public_link"
      holderId: string
      authMethod: "link" | "link_otp"
    }
  | { type: "anonymous" }
  | { type: "host_cli"; command: `remit:${string}` }

// A job's own principal, named by its `JobMap` entry, so a reader can tell which job wrote the row
// from the same name the scheduler and the queue metrics use.
export function jobAuditActor(
  job: JobName,
  onBehalfOfUserId: string | null = null
): Extract<AuditActor, { type: "system" }> {
  return { type: "system", name: job, onBehalfOfUserId, authMethod: "none" }
}
