import { randomUUID } from "node:crypto"

import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import {
  organization as organizationPlugin,
  twoFactor as twoFactorPlugin
} from "better-auth/plugins"
import { defaultAc, ownerAc } from "better-auth/plugins/organization/access"

import { escapeHtml } from "@remit/core"

import { env } from "@/lib/config/env"
import { rateLimitInstance, toBetterAuthRateLimitStorage } from "@/lib/rateLimit"

import { database } from "@/database"
import {
  accounts,
  invitations,
  members,
  organizations,
  sessions,
  twoFactors,
  users,
  verifications
} from "@/database/schema"

import { sendTransactionalEmail } from "@/features/email/server"

import { authAudit } from "./authAudit"
import { admitRegistration, refuseClosedRegistration } from "./registrationGate"
import { auditTotpEnrolment, totpReconfigure } from "./totpReconfigure"

// Accountant and assistant deliberately share one role with no organization, member, invitation or
// team permissions: Remit runs one organization per instance, so only the owner may ever change
// membership or invite anyone. Feature-level authorization is done by `requireRole` in session.ts,
// not by these Better Auth permissions.
const limitedOrganizationRole = defaultAc.newRole({
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: ["read"]
})

export const auth = betterAuth({
  appName: "Remit",
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.REMIT_PUBLIC_URL,
  advanced: {
    database: {
      // Better Auth's own id generator produces short random strings; the auth tables in
      // database/schema are `uuid` columns, so ids must be generated as UUIDs here to be storable.
      generateId: () => randomUUID()
    }
  },
  // Every `/organization/*` route Better Auth mounts is closed over HTTP: the router answers `404`
  // from these paths before the handler runs (`ctx.options.disabledPaths` in better-auth's
  // `onRequest`). Remit runs one organization per instance, created only by setup, so no client ever
  // needs these routes, and a direct call would skip Remit's audit entry, events and session
  // revocation. The team server actions keep working because `auth.api.*` runs the endpoints
  // server-side and never passes through `disabledPaths`. The guard test enumerates the installed
  // plugin's organization endpoints and fails if any is missing from this list, so a newly added or
  // newly enabled organization route cannot appear open.
  disabledPaths: [
    "/organization/create",
    "/organization/update",
    "/organization/delete",
    "/organization/set-active",
    "/organization/get-organization",
    "/organization/get-full-organization",
    "/organization/list",
    "/organization/invite-member",
    "/organization/cancel-invitation",
    "/organization/accept-invitation",
    "/organization/get-invitation",
    "/organization/reject-invitation",
    "/organization/list-invitations",
    "/organization/get-active-member",
    "/organization/get-active-member-role",
    "/organization/list-members",
    "/organization/list-user-invitations",
    "/organization/check-slug",
    "/organization/has-permission",
    "/organization/remove-member",
    "/organization/update-member-role",
    "/organization/leave"
  ],
  database: drizzleAdapter(database, {
    provider: "pg",
    schema: {
      user: users,
      session: sessions,
      account: accounts,
      verification: verifications,
      twoFactor: twoFactors,
      organization: organizations,
      member: members,
      invitation: invitations
    }
  }),
  emailAndPassword: {
    enabled: true,
    autoSignIn: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendAuthLinkEmail({
        to: user.email,
        subject: "Reset your Remit password",
        intro: "We received a request to reset your Remit password.",
        cta: "Reset password",
        url
      })
    }
  },
  // The registration gate runs in two places (see registrationGate.ts): `refuseClosedRegistration`
  // is an endpoint middleware that refuses a closed instance before Better Auth looks the address up,
  // so an existing address is never revealed; `admitRegistration` below is the final guard that
  // claims the `instance` row and lets the unique index settle the race.
  hooks: {
    before: refuseClosedRegistration
  },
  // Plugins cannot add database hooks, so the registration gate and the enrolment audit are
  // registered here. `admitRegistration` runs before the user row is written and is what closes
  // open sign-up: see registrationGate.ts.
  databaseHooks: {
    user: {
      create: { before: admitRegistration },
      update: { after: auditTotpEnrolment }
    }
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url }) => {
      await sendAuthLinkEmail({
        to: user.email,
        subject: "Verify your Remit email address",
        intro: "Confirm this email address to finish the requested Remit account change.",
        cta: "Verify email address",
        url
      })
    }
  },
  user: {
    changeEmail: {
      enabled: true
    }
  },
  plugins: [
    twoFactorPlugin({
      issuer: "Remit"
    }),
    totpReconfigure,
    authAudit,
    organizationPlugin({
      creatorRole: "owner",
      // One organization per instance, created only by setup as a system action
      // (`body.userId`, no session headers — the one path this check does not cover). Any
      // session-bearing create is refused (`403`), and deletion is closed server-side too; these
      // back `disabledPaths` above so even an `auth.api.*` caller cannot create a second
      // organization or delete the one that exists.
      allowUserToCreateOrganization: false,
      disableOrganizationDeletion: true,
      // Better Auth turns this on by default whenever `advanced.database.generateId` is customized,
      // because it can no longer prove the invitation id is opaque and treats it as guessable. The
      // generator above is `randomUUID`, which is exactly the opaque case the default is protecting
      // — and leaving it on would make the feature unusable on the instances that need it most: an
      // instance with no SMTP configured (email setup is optional) can never verify an invitee's
      // address, so the invitee could never accept. Changing `generateId` to something guessable
      // means this line has to go back.
      requireEmailVerificationOnInvitation: false,
      roles: {
        owner: ownerAc,
        accountant: limitedOrganizationRole,
        assistant: limitedOrganizationRole
      }
    })
  ],
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    // With the cookie cache on, a session read can be up to five minutes stale, which matters for
    // anything reacting to a just-changed session (TOTP enrolment, role change, revocation).
    // `getSession` in session.ts takes `disableCookieCache` for exactly those call sites.
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60
    }
  },
  rateLimit: {
    enabled: true,
    window: 900,
    max: 100,
    customStorage: toBetterAuthRateLimitStorage(rateLimitInstance),
    customRules: {
      "/sign-in/email": { window: 900, max: 10 },
      "/sign-up/email": { window: 3600, max: 3 },
      "/request-password-reset": { window: 3600, max: 5 }
    }
  }
})

type AuthLinkEmail = {
  to: string
  subject: string
  intro: string
  cta: string
  url: string
}

async function sendAuthLinkEmail({ to, subject, intro, cta, url }: AuthLinkEmail): Promise<void> {
  await sendTransactionalEmail({
    to,
    subject,
    text: `${intro}\n\n${cta}: ${url}\n\nIf you did not request this, you can ignore this email.`,
    html: [
      `<p>${escapeHtml(intro)}</p>`,
      `<p><a href="${escapeHtml(url)}">${escapeHtml(cta)}</a></p>`,
      "<p>If you did not request this, you can ignore this email.</p>"
    ].join("\n")
  })
}

export type Session = typeof auth.$Infer.Session
export type User = typeof auth.$Infer.Session.user
