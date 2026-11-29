import { type webhookDeliveries, type webhookEndpoints } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const webhooksDataClasses = {
  webhook_endpoints: {
    class: "configuration",
    subject: { kind: "principal", path: ["createdByUserId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      url: { sensitivity: "normal", freeText: false },
      events: { sensitivity: "normal", freeText: false },
      secret: { class: "credential", sensitivity: "secret", freeText: false },
      active: { sensitivity: "normal", freeText: false },
      disabledReason: { sensitivity: "normal", freeText: false },
      consecutiveFailures: { sensitivity: "normal", freeText: false },
      createdByUserId: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof webhookEndpoints>>,
  webhook_deliveries: {
    class: "operationalLog",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      endpointId: { sensitivity: "normal", freeText: false },
      event: { sensitivity: "normal", freeText: false },
      // Normal: `WEBHOOK_PAYLOAD_FIELDS` in features/webhooks/services/payload.ts lets only record
      // ids and scalar facts into a payload, so no name or email is stored. The subject is reachable
      // only through those ids, and no foreign key carries them.
      payload: { subject: { kind: "indirect" }, sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      attemptCount: { sensitivity: "normal", freeText: false },
      attempts: { sensitivity: "normal", freeText: false },
      lastStatusCode: { sensitivity: "normal", freeText: false },
      completedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof webhookDeliveries>>
}
