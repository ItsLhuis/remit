import path from "node:path"

import { logger } from "@/lib/logger"

import { envSchema } from "./envSchema"
import { findWorkspaceRoot } from "./workspaceRoot"

// The placeholders below exist so `next build` can run in an image build with no real secrets
// available. They are gated on both an explicit opt-in and the build lifecycle event so they can
// never be reached by a running server: the placeholder encryption key is all zero bytes, and an
// instance booting with it would write data nobody can recover. Nothing here may be relaxed into a
// runtime fallback.
const isBuildEnvValidationSkipped =
  process.env.REMIT_BUILD_ENV_VALIDATION === "skip" && process.env.npm_lifecycle_event === "build"

const parsed = isBuildEnvValidationSkipped
  ? envSchema.safeParse({
      ...process.env,
      DATABASE_URL: "postgresql://placeholder:placeholder@localhost:5432/placeholder",
      REDIS_URL: "redis://localhost:6379",
      BETTER_AUTH_SECRET: "build-time-placeholder-secret-for-image-builds-only",
      REMIT_PUBLIC_URL: "http://localhost:3000",
      REMIT_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      S3_ENDPOINT: "http://localhost:9000",
      S3_ACCESS_KEY_ID: "build-time-placeholder-access-key",
      S3_SECRET_ACCESS_KEY: "build-time-placeholder-secret-key"
    })
  : envSchema.safeParse(process.env)

if (!parsed.success) {
  logger.fatal(
    {
      action: "env.validate",
      issues: parsed.error.issues.map((issue) => ({
        name: issue.path.join("."),
        message: issue.message
      }))
    },
    "Invalid environment variables"
  )
  process.exit(1)
}

// A relative `REMIT_DATA_DIR` or `REMIT_AUDIT_DIR` names a directory under the workspace root, the
// `./data` and `./audit` that docker-compose.yml mounts, never one under the working directory: host
// commands run from `apps/web`. Resolving them once here hands every consumer the same absolute path.
export const env = {
  ...parsed.data,
  REMIT_DATA_DIR: path.resolve(findWorkspaceRoot(), parsed.data.REMIT_DATA_DIR),
  REMIT_AUDIT_DIR: path.resolve(findWorkspaceRoot(), parsed.data.REMIT_AUDIT_DIR)
}
