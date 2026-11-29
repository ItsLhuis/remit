import {
  type accounts,
  type sessions,
  type twoFactors,
  type users,
  type verifications
} from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const authDataClasses = {
  accounts: {
    class: "credential",
    subject: { kind: "principal", path: ["userId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      accountId: { sensitivity: "normal", freeText: false },
      providerId: { sensitivity: "normal", freeText: false },
      userId: { sensitivity: "normal", freeText: false },
      accessToken: { sensitivity: "secret", freeText: false },
      refreshToken: { sensitivity: "secret", freeText: false },
      idToken: { sensitivity: "secret", freeText: false },
      accessTokenExpiresAt: { sensitivity: "normal", freeText: false },
      refreshTokenExpiresAt: { sensitivity: "normal", freeText: false },
      scope: { sensitivity: "normal", freeText: false },
      password: { sensitivity: "secret", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof accounts>>,
  sessions: {
    class: "securityLog",
    subject: { kind: "principal", path: ["userId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      expiresAt: { sensitivity: "normal", freeText: false },
      token: { class: "credential", sensitivity: "secret", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false },
      ipAddress: { sensitivity: "personal", freeText: false },
      userAgent: { sensitivity: "personal", freeText: false },
      activeOrganizationId: { sensitivity: "normal", freeText: false },
      userId: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof sessions>>,
  two_factors: {
    class: "credential",
    subject: { kind: "principal", path: ["userId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      secret: { sensitivity: "secret", freeText: false },
      backupCodes: { sensitivity: "secret", freeText: false },
      userId: { sensitivity: "normal", freeText: false },
      verified: { sensitivity: "normal", freeText: false },
      failedVerificationCount: { class: "securityLog", sensitivity: "normal", freeText: false },
      lockedUntil: { class: "securityLog", sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof twoFactors>>,
  // Indirect: Better Auth encodes the identifier per flow (a password reset keeps its token in
  // `identifier` and the user id in `value`), so no column names the subject the same way twice.
  verifications: {
    class: "credential",
    subject: { kind: "indirect" },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      identifier: { sensitivity: "secret", freeText: false },
      value: { sensitivity: "secret", freeText: false },
      expiresAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof verifications>>,
  users: {
    class: "principal",
    subject: { kind: "principal", path: [] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "personal", freeText: false },
      email: { sensitivity: "personal", freeText: false },
      emailVerified: { sensitivity: "normal", freeText: false },
      // The avatar's storage key, matched against `uploads.path` by `readUploadReferences` in
      // lib/storage/objectDeletions.ts, because no foreign key carries it.
      image: {
        sensitivity: "personal",
        freeText: false,
        storage: "file",
        uploadReference: "storageKey"
      },
      twoFactorEnabled: { sensitivity: "normal", freeText: false },
      mustChangePassword: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof users>>
}
