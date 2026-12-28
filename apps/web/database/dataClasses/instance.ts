import { type instance } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// The single-row instance claim. It names no one and holds no personal data: a boolean marker and
// its timestamps, so it has no subject of its own.
export const instanceDataClasses = {
  instance: {
    class: "configuration",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      singleton: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof instance>>
}
