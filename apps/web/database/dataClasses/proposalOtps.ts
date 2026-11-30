import { type proposalOtps } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const proposalOtpsDataClasses = {
  proposal_otps: {
    class: "credential",
    subject: { kind: "party", path: ["proposalId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      proposalId: { sensitivity: "normal", freeText: false },
      action: { sensitivity: "normal", freeText: false },
      codeHash: { sensitivity: "secret", freeText: false },
      // The address the code was mailed to, the client's or one of its contacts', which no foreign
      // key leads to.
      email: {
        subject: { kinds: ["party"], byValue: ["email"] },
        sensitivity: "personal",
        freeText: false
      },
      expiresAt: { sensitivity: "normal", freeText: false },
      attempts: { class: "securityLog", sensitivity: "normal", freeText: false },
      usedAt: { class: "securityLog", sensitivity: "normal", freeText: false },
      invalidatedAt: { class: "securityLog", sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof proposalOtps>>
}
