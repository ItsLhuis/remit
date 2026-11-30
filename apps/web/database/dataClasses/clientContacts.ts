import { type clientContacts } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const clientContactsDataClasses = {
  // A subject root of its own rather than a path through `clientId`: a contact is a different
  // person from the client, whose own data an erasure must find; `clientId` links the contact to the
  // client's party.
  client_contacts: {
    class: "partyMaster",
    subject: { kind: "party", path: [] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "personal", freeText: false },
      email: { class: "contactPoint", sensitivity: "personal", freeText: false },
      phone: { class: "contactPoint", sensitivity: "personal", freeText: false },
      // Free text: `clientContactFormSchema` in features/clients/schemas.ts takes any text, not a
      // fixed role.
      role: { sensitivity: "normal", freeText: true },
      isPrimary: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof clientContacts>>
}
