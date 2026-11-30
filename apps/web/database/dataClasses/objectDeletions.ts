import { type objectDeletions } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const objectDeletionsDataClasses = {
  object_deletions: {
    class: "operationalLog",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      bucket: { sensitivity: "normal", freeText: false },
      // Personal: the key of a released export or upload can end in a file name that carries a
      // person's name.
      key: { sensitivity: "personal", freeText: false, storage: "file" },
      attempts: { sensitivity: "normal", freeText: false },
      lastAttemptAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof objectDeletions>>
}
