import { type apiTokens } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const apiTokensDataClasses = {
  api_tokens: {
    class: "configuration",
    subject: { kind: "principal", path: ["createdByUserId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "normal", freeText: false },
      tokenHash: { class: "credential", sensitivity: "secret", freeText: false },
      // Not secret: the list shows it so an owner can tell tokens apart.
      tokenPrefix: { class: "credential", sensitivity: "normal", freeText: false },
      scopes: { sensitivity: "normal", freeText: false },
      createdByUserId: { sensitivity: "normal", freeText: false },
      expiresAt: { sensitivity: "normal", freeText: false },
      lastUsedAt: { class: "securityLog", sensitivity: "normal", freeText: false },
      revokedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof apiTokens>>
}
