import { type taxRates } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const taxRatesDataClasses = {
  tax_rates: {
    class: "configuration",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "normal", freeText: false },
      percentage: { sensitivity: "normal", freeText: false },
      isDefault: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof taxRates>>
}
