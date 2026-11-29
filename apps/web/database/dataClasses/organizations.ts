import { type invitations, type members, type organizations } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const organizationsDataClasses = {
  organizations: {
    class: "configuration",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      // A sole trader's business name, as `settings.businessName` is.
      name: { sensitivity: "personal", freeText: false },
      slug: { sensitivity: "normal", freeText: false },
      // No upload reference: features/settings/business/mutations.ts writes here the storage key of
      // the upload that `settings.businessLogoUploadId` already references by foreign key.
      logo: { sensitivity: "normal", freeText: false, storage: "file" },
      metadata: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof organizations>>,
  members: {
    class: "principal",
    subject: { kind: "principal", path: ["userId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      userId: { sensitivity: "normal", freeText: false },
      organizationId: { sensitivity: "normal", freeText: false },
      role: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof members>>,
  // By value: no user row exists for the invitee until the invitation is accepted.
  invitations: {
    class: "principal",
    subject: { kinds: ["principal"], byValue: ["email"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      email: { sensitivity: "personal", freeText: false },
      organizationId: { sensitivity: "normal", freeText: false },
      inviterId: {
        subject: { kind: "principal", path: ["inviterId"] },
        sensitivity: "normal",
        freeText: false
      },
      role: { sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      expiresAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof invitations>>
}
