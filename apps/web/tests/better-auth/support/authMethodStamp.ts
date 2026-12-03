import { type BetterAuthPlugin } from "better-auth"

// The methods a session can record: one value per sign-in path the two instances offer.
const AUTH_METHODS = [
  "password",
  "password_totp",
  "password_backup_code",
  "passkey",
  "sso_oidc",
  "sso_saml",
  "email_otp",
  "magic_link"
] as const

export type AuthMethod = (typeof AUTH_METHODS)[number]

// Keyed by the endpoint's route pattern, which is what Better Auth hands a database hook as the
// endpoint context's `path` for HTTP and `auth.api` calls alike (`better-auth`
// `dist/api/dispatch.mjs`). A second factor is asked for only after a password sign-in
// (`twoFactor`'s `signInPaths`), so the two-factor verification paths always complete one. Sign-up
// signs the user in with the password just chosen. `/sso/callback` is the OIDC callback used when
// `sso({ redirectURI })` is set.
const AUTH_METHOD_BY_SIGN_IN_PATH: ReadonlyMap<string, AuthMethod> = new Map([
  ["/sign-in/email", "password"],
  ["/sign-up/email", "password"],
  ["/two-factor/verify-totp", "password_totp"],
  ["/two-factor/verify-backup-code", "password_backup_code"],
  ["/passkey/verify-authentication", "passkey"],
  ["/sso/callback/:providerId", "sso_oidc"],
  ["/sso/callback", "sso_oidc"],
  ["/sso/saml2/sp/acs/:providerId", "sso_saml"],
  ["/sign-in/email-otp", "email_otp"],
  ["/magic-link/verify", "magic_link"]
])

// `/change-password` with `revokeOtherSessions` re-issues the session without passing its fields
// on, for the user the request is signed in as (`better-auth` `dist/api/routes/update-user.mjs`).
// It is the only path that may read the signed-in session: elsewhere that session can belong to
// another user, as on `/verify-email` with `autoSignInAfterVerification`, which signs in the link's
// user whatever cookie the request carries.
const PASSWORD_CHANGE_PATH = "/change-password"

// Stamps how a session signed in on its row as it is created. The field takes no input, so
// `/update-session` refuses it, and no sign-in endpoint copies its body into the session. A session
// Better Auth re-issues keeps the method of the one it replaces: `twoFactor` passes the old
// session's fields into the new one on enrolment, enable and disable, and a password change reads
// the signed-in session. Any other session is refused, so a path outside the vocabulary fails its
// sign-in instead of carrying a method that does not describe it. Better Auth runs the database
// hooks a plugin's `init` returns beside the instance's own (`better-auth`
// `dist/context/helpers.mjs`), so the stamp needs nothing from either instance's options.
export function authMethodStamp() {
  return {
    id: "auth-method-stamp",
    schema: {
      session: {
        fields: {
          authMethod: { type: "string", required: false, input: false }
        }
      }
    },
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            create: {
              before: async (session, context) => {
                const path = context?.path ?? ""
                const authMethod =
                  readAuthMethod(session) ??
                  AUTH_METHOD_BY_SIGN_IN_PATH.get(path) ??
                  (path === PASSWORD_CHANGE_PATH
                    ? readAuthMethod(context?.context.session?.session)
                    : undefined)

                if (!authMethod) return false

                return { data: { ...session, authMethod } }
              }
            }
          }
        }
      }
    })
  } satisfies BetterAuthPlugin
}

function isAuthMethod(value: unknown): value is AuthMethod {
  return AUTH_METHODS.some((authMethod) => authMethod === value)
}

function readAuthMethod(session: Record<string, unknown> | undefined): AuthMethod | undefined {
  const authMethod = session?.authMethod

  return isAuthMethod(authMethod) ? authMethod : undefined
}
