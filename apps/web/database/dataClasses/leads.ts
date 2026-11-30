import { type leads } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const leadsDataClasses = {
  leads: {
    class: "prospect",
    subject: { kind: "party", path: [] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      firstName: { sensitivity: "personal", freeText: false },
      lastName: { sensitivity: "personal", freeText: false },
      // Personal: a lead with no person's name is shown by its company, often a sole trader's name.
      company: { sensitivity: "personal", freeText: false },
      email: { class: "contactPoint", sensitivity: "personal", freeText: false },
      phone: { class: "contactPoint", sensitivity: "personal", freeText: false },
      // Personal: the source is typed freely, and a referral names the person who referred the lead.
      source: { sensitivity: "personal", freeText: true },
      status: { sensitivity: "normal", freeText: false },
      // Sensitive like `clients.notes`, though stored in plaintext: sensitivity does not imply
      // encryption.
      notes: { sensitivity: "sensitive", freeText: true },
      convertedAt: { sensitivity: "normal", freeText: false },
      convertedToClientId: { sensitivity: "normal", freeText: false },
      lostReason: { sensitivity: "personal", freeText: true },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof leads>>
}
