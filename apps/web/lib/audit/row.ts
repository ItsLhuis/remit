import { type auditLogs } from "@/database/schema"

import { type AuditActor } from "./actor"
import { type AuditEventMap, type AuditEventName } from "./events"
import { parseAuditMetadata, type AuditMetadataObject } from "./metadata"

// What the row is about. `id` is null for a target that names no row (`instance`, `report`), and
// `type` is one of the targets declared in `database/dataClasses/auditLogs.ts`.
export type AuditTarget = { type: string; id: string | null }

type AuditMetadataField<TEvent extends AuditEventName> = AuditEventMap[TEvent] extends null
  ? { metadata?: null }
  : { metadata: AuditEventMap[TEvent] }

export type AuditEntryInput<TEvent extends AuditEventName> = {
  actor: AuditActor
  target?: AuditTarget | null
  ipAddress?: string | null
  userAgent?: string | null
} & AuditMetadataField<TEvent>

type AuditLogInsert = typeof auditLogs.$inferInsert

export type AuditRow = Required<
  Pick<
    AuditLogInsert,
    | "event"
    | "actorType"
    | "actorId"
    | "onBehalfOfType"
    | "onBehalfOfId"
    | "sessionId"
    | "authMethod"
    | "actorRoles"
    | "actorUserId"
    | "targetEntityType"
    | "targetEntityId"
    | "ipAddress"
    | "userAgent"
  >
> & { metadata: AuditMetadataObject | null }

type PrincipalColumns = Pick<
  AuditRow,
  | "actorType"
  | "actorId"
  | "onBehalfOfType"
  | "onBehalfOfId"
  | "sessionId"
  | "authMethod"
  | "actorRoles"
  | "actorUserId"
>

const NO_PRINCIPAL_DETAIL = {
  onBehalfOfType: null,
  onBehalfOfId: null,
  sessionId: null,
  authMethod: null,
  actorRoles: null,
  actorUserId: null
} as const

// Pure, so a command that holds only a postgres.js client can import it without opening the
// application's database connection, and insert the same row `writeAuditEntry` inserts.
export function buildAuditRow<TEvent extends AuditEventName>(
  event: TEvent,
  input: AuditEntryInput<TEvent>
): AuditRow {
  const principal = toPrincipalColumns(input.actor)

  assertPrincipal(principal)

  return {
    event,
    ...principal,
    targetEntityType: input.target?.type ?? null,
    targetEntityId: input.target?.id ?? null,
    metadata: parseAuditMetadata(input.metadata),
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null
  }
}

// `actor_user_id` is still filled for a `user` actor, and for no other, because readers that have
// not moved to `actor_type` and `actor_id` yet find the acting user there.
function toPrincipalColumns(actor: AuditActor): PrincipalColumns {
  switch (actor.type) {
    case "user":
      return {
        ...NO_PRINCIPAL_DETAIL,
        actorType: "user",
        actorId: actor.userId,
        sessionId: actor.sessionId,
        authMethod: actor.authMethod,
        actorRoles: toRoles(actor.roles),
        actorUserId: actor.userId
      }
    case "api_token":
      return {
        ...NO_PRINCIPAL_DETAIL,
        actorType: "api_token",
        actorId: actor.tokenId,
        onBehalfOfType: "user",
        onBehalfOfId: actor.createdByUserId,
        authMethod: "api_token",
        actorRoles: toRoles(actor.roles)
      }
    case "system":
      return {
        ...NO_PRINCIPAL_DETAIL,
        actorType: "system",
        actorId: actor.name,
        onBehalfOfType: actor.onBehalfOfUserId === null ? null : "user",
        onBehalfOfId: actor.onBehalfOfUserId,
        authMethod: actor.authMethod
      }
    case "public_link":
      return {
        ...NO_PRINCIPAL_DETAIL,
        actorType: "public_link",
        actorId: actor.holderId,
        authMethod: actor.authMethod
      }
    case "anonymous":
      return { ...NO_PRINCIPAL_DETAIL, actorType: "anonymous", actorId: null }
    case "host_cli":
      return {
        ...NO_PRINCIPAL_DETAIL,
        actorType: "host_cli",
        actorId: actor.command,
        authMethod: "host_shell"
      }
  }
}

// The checks `audit_logs` itself will make once its constraints exist, made here first so a writer
// that reaches past the types (a script, a cast, an empty id) is refused before the insert: only an
// anonymous actor has no id, and an on-behalf-of principal is named whole or not at all.
function assertPrincipal(principal: PrincipalColumns): void {
  if ((principal.actorType === "anonymous") !== (principal.actorId === null)) {
    throw new Error("Audit actor id must be null exactly when the actor is anonymous")
  }

  if ((principal.onBehalfOfType === null) !== (principal.onBehalfOfId === null)) {
    throw new Error("Audit on-behalf-of type and id must be set together")
  }

  for (const id of [principal.actorId, principal.onBehalfOfId, principal.sessionId]) {
    if (id !== null && (typeof id !== "string" || id.length === 0)) {
      throw new Error("Audit principal ids must be non-empty strings")
    }
  }
}

function toRoles(roles: readonly string[] | null): string[] | null {
  return roles === null ? null : [...roles]
}
