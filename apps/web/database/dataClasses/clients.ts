import { type clients } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const clientsDataClasses = {
  clients: {
    class: "partyMaster",
    subject: { kind: "party", path: [] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "personal", freeText: false },
      email: { class: "contactPoint", sensitivity: "personal", freeText: false },
      phone: { class: "contactPoint", sensitivity: "personal", freeText: false },
      website: { sensitivity: "personal", freeText: false },
      taxId: { sensitivity: "personal", freeText: false },
      addressLine1: { sensitivity: "personal", freeText: false },
      addressLine2: { sensitivity: "personal", freeText: false },
      city: { sensitivity: "personal", freeText: false },
      state: { sensitivity: "personal", freeText: false },
      postalCode: { sensitivity: "personal", freeText: false },
      country: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      locale: { sensitivity: "normal", freeText: false },
      defaultHourlyRateCents: { sensitivity: "normal", freeText: false },
      notes: { sensitivity: "sensitive", freeText: true },
      imageUploadId: { sensitivity: "normal", freeText: false },
      portalToken: { class: "credential", sensitivity: "secret", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof clients>>
}
