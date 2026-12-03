import { randomBytes, randomUUID } from "node:crypto"

import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { emailOTP, magicLink, organization, twoFactor } from "better-auth/plugins"
import { defaultAc, ownerAc } from "better-auth/plugins/organization/access"

import { database } from "@/tests/integration/database"

import { buildSpikeTables } from "./spikeSchema"

export const SPIKE_BASE_URL = "http://localhost:3000"
export const WORKFORCE_BASE_PATH = "/api/auth"
export const PORTAL_BASE_PATH = "/api/portal-auth"
export const PORTAL_COOKIE_PREFIX = "remit_portal"
// The session cookie cache `apps/web/lib/auth/index.ts` runs the workforce with.
export const SESSION_COOKIE_CACHE = { enabled: true, maxAge: 5 * 60 }
// The email and password settings `apps/web/lib/auth/index.ts` runs the workforce with, less its
// email transport.
export const WORKFORCE_EMAIL_AND_PASSWORD = {
  enabled: true,
  autoSignIn: true,
  minPasswordLength: 12,
  maxPasswordLength: 128,
  revokeSessionsOnPasswordReset: true
}

export type PortalMessage =
  | {
      kind: "email-otp"
      email: string
      otp: string
      type: "sign-in" | "email-verification" | "forget-password" | "change-email"
    }
  | { kind: "magic-link"; email: string; url: string; token: string }

// `options` is merged shallowly over the instance's own: a nested object such as `session` or
// `advanced` passed here replaces the instance's one whole. `transaction` turns on the Drizzle
// adapter's native transactions, which `apps/web/lib/auth/index.ts` leaves off; without them the
// adapter runs a transaction's statements one by one, with no rollback.
export type SpikeInstanceOptions<Plugins extends BetterAuthPlugin[]> = {
  secret?: string
  transaction?: boolean
  plugins?: Plugins
  options?: Omit<BetterAuthOptions, "database" | "plugins">
}

const limitedOrganizationRole = defaultAc.newRole({
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: ["read"]
})

// The portal has no passwords, yet Better Auth mounts its core email and password routes on every
// instance and only sign-up and sign-in check `emailAndPassword.enabled`; the others stay live, and
// `emailOTP` serves a password reset that creates a credential account, so each answers 404
// instead. `/reset-password/:token` cannot be listed, since the check matches exact paths; it only
// reads tokens `/request-password-reset` writes. The check runs in the HTTP handler only, so an
// `auth.api` call still reaches these routes: `auth.api.requestPasswordResetEmailOTP` followed by
// `auth.api.resetPasswordEmailOTP` gives a contact a credential account.
const PORTAL_DISABLED_PATHS = [
  "/sign-up/email",
  "/sign-in/email",
  "/request-password-reset",
  "/reset-password",
  "/change-password",
  "/verify-password",
  "/email-otp/request-password-reset",
  "/forget-password/email-otp",
  "/email-otp/reset-password"
]

// The workforce side as `apps/web/lib/auth/index.ts` configures it, without the parts that need the
// application around it (email transport, audit plugins, Redis rate limiting).
export function buildWorkforceAuth<const Plugins extends BetterAuthPlugin[] = []>(
  extra: SpikeInstanceOptions<Plugins> = {}
) {
  const options = {
    appName: "Remit",
    secret: extra.secret ?? generateSecret(),
    baseURL: SPIKE_BASE_URL,
    basePath: WORKFORCE_BASE_PATH,
    advanced: { database: { generateId: () => randomUUID() } },
    emailAndPassword: WORKFORCE_EMAIL_AND_PASSWORD,
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: SESSION_COOKIE_CACHE
    },
    rateLimit: { enabled: false },
    plugins: [
      twoFactor({ issuer: "Remit" }),
      organization({
        creatorRole: "owner",
        // Off for production's reason: ids come from `randomUUID`, so invitation ids are opaque.
        requireEmailVerificationOnInvitation: false,
        roles: {
          owner: ownerAc,
          accountant: limitedOrganizationRole,
          assistant: limitedOrganizationRole
        }
      }),
      ...(extra.plugins ?? [])
    ],
    ...extra.options
  }
  const tables = buildSpikeTables(options)
  const auth = betterAuth({
    ...options,
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: tables,
      transaction: extra.transaction ?? false
    })
  })

  return { auth, tables }
}

// The external-contact side: its own base path, cookie prefix and `portal_` tables, signing in by
// email OTP and magic link, with every message kept in `outbox` instead of sent.
export function buildPortalAuth<const Plugins extends BetterAuthPlugin[] = []>(
  extra: SpikeInstanceOptions<Plugins> = {}
) {
  const outbox: PortalMessage[] = []
  const options = {
    appName: "Remit",
    secret: extra.secret ?? generateSecret(),
    baseURL: SPIKE_BASE_URL,
    basePath: PORTAL_BASE_PATH,
    advanced: {
      cookiePrefix: PORTAL_COOKIE_PREFIX,
      database: { generateId: () => randomUUID() }
    },
    user: { modelName: portalModelName("user") },
    session: { modelName: portalModelName("session") },
    account: { modelName: portalModelName("account") },
    verification: { modelName: portalModelName("verification") },
    disabledPaths: PORTAL_DISABLED_PATHS,
    rateLimit: { enabled: false },
    plugins: [
      emailOTP({
        sendVerificationOTP: async ({ email, otp, type }) => {
          outbox.push({ kind: "email-otp", email, otp, type })
        }
      }),
      magicLink({
        sendMagicLink: ({ email, url, token }) => {
          outbox.push({ kind: "magic-link", email, url, token })
        }
      }),
      ...(extra.plugins ?? [])
    ].map(withPortalModelNames),
    ...extra.options
  }
  const tables = buildSpikeTables(options)
  const auth = betterAuth({
    ...options,
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: tables,
      transaction: extra.transaction ?? false
    })
  })

  return { auth, tables, outbox }
}

function generateSecret(): string {
  return randomBytes(32).toString("base64url")
}

function portalModelName(model: string): string {
  return `portal_${model}`
}

// Renames every table a plugin declares, which is what each plugin's own `schema` option does one
// model at a time; core models keep the name set on the instance options.
function withPortalModelNames<Plugin extends BetterAuthPlugin>(plugin: Plugin): Plugin {
  if (!plugin.schema) return plugin

  const schema = Object.fromEntries(
    Object.entries(plugin.schema).map(([model, table]) => [
      model,
      { ...table, modelName: portalModelName(model) }
    ])
  )

  return { ...plugin, schema }
}
