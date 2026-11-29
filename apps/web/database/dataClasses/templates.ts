import { type templates } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const templatesDataClasses = {
  templates: {
    class: "configuration",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      type: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "normal", freeText: false },
      description: { sensitivity: "normal", freeText: true },
      subject: { sensitivity: "normal", freeText: true },
      // Image blocks carry an `uploadId` with no foreign key behind it, which
      // `readUploadReferences` in lib/storage/objectDeletions.ts reads with a JSON path.
      blocks: {
        subject: { kind: "indirect" },
        sensitivity: "normal",
        freeText: true,
        uploadReference: "blockUploadIds"
      },
      pageSettings: { sensitivity: "normal", freeText: false },
      isDefault: { sensitivity: "normal", freeText: false },
      isSystem: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof templates>>
}
