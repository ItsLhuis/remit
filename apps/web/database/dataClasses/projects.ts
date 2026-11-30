import { type projects } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const projectsDataClasses = {
  projects: {
    class: "workRecord",
    subject: { kind: "party", path: ["clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "normal", freeText: false },
      description: { sensitivity: "normal", freeText: true },
      status: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      budgetCents: { sensitivity: "normal", freeText: false },
      hourlyRateCents: { sensitivity: "normal", freeText: false },
      startDate: { sensitivity: "normal", freeText: false },
      endDate: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof projects>>
}
