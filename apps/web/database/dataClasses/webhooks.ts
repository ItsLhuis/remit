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
      // Event payloads carry client names and emails, and no foreign key leads to whom they name.
      payload: { subject: { kind: "indirect" }, sensitivity: "personal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      attemptCount: { sensitivity: "normal", freeText: false },
      attempts: { subject: { kind: "indirect" }, sensitivity: "personal", freeText: false },
      lastStatusCode: { sensitivity: "normal", freeText: false },
      completedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof webhookDeliveries>>
}
