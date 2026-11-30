import { type tasks } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const tasksDataClasses = {
  tasks: {
    class: "workRecord",
    subject: { kind: "party", path: ["projectId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      title: { sensitivity: "normal", freeText: true },
      description: { sensitivity: "normal", freeText: true },
      status: { sensitivity: "normal", freeText: false },
      priority: { sensitivity: "normal", freeText: false },
      dueAt: { sensitivity: "normal", freeText: false },
      completedAt: { sensitivity: "normal", freeText: false },
      position: { sensitivity: "normal", freeText: false },
      hourlyRateCents: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof tasks>>
}
