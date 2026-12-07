import type postgres from "postgres"

import { type AuditEventMap } from "@/lib/audit/events"
import { insertAuditRowWithPostgres } from "@/lib/audit/postgresInsert"
import { buildAuditRow } from "@/lib/audit/row"

import { type RotationAuditEvent } from "./progress"

type Sql = postgres.Sql

const ROTATION_ACTOR = { type: "host_cli", command: "remit:rotate-encryption-key" } as const

export async function writeRotationAudit<TEvent extends RotationAuditEvent>(
  client: Sql,
  event: TEvent,
  metadata: AuditEventMap[TEvent]
): Promise<void> {
  const row = buildAuditRow<RotationAuditEvent>(event, {
    actor: ROTATION_ACTOR,
    target: { type: "instance", id: null },
    metadata
  })

  await insertAuditRowWithPostgres(client, row)
}
