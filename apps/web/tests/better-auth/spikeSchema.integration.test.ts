import { randomBytes } from "node:crypto"

import { cimd } from "@better-auth/cimd"
import { mcp } from "@better-auth/mcp"
import { passkey } from "@better-auth/passkey"
import { scim } from "@better-auth/scim"
import { sso } from "@better-auth/sso"

import { type BetterAuthOptions } from "better-auth"
import { type DBFieldAttribute, getAuthTables } from "better-auth/db"
import { jwt, twoFactor } from "better-auth/plugins"

import { sql } from "drizzle-orm"

import { expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { buildPortalAuth, buildWorkforceAuth, SPIKE_BASE_URL } from "./support/instances"
import { createSpikeSchema, dropSpikeSchema, SPIKE_SCHEMA_NAME } from "./support/spikeSchema"

type TableDescription = {
  table: string
  fields: string[]
}

type CatalogRow = {
  table_name: string
  column_name: string
  data_type: string
}

function buildPasskey() {
  return passkey({ rpID: "localhost", rpName: "Remit", origin: SPIKE_BASE_URL })
}

// Every plugin the proofs put on the workforce instance. `mcp()` is the OAuth provider configured
// for MCP and cannot be combined with a separate `oauthProvider()`, so it stands for both here.
function buildFullWorkforceAuth() {
  return buildWorkforceAuth({
    plugins: [
      sso(),
      scim({
        connections: [],
        managedConnections: { credentialHashSecret: randomBytes(32).toString("hex") }
      }),
      buildPasskey(),
      jwt(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${SPIKE_BASE_URL}/api/mcp`
      }),
      cimd({
        fetchClientMetadataResource: () =>
          Promise.reject(new Error("The schema snapshot never fetches client metadata"))
      })
    ]
  })
}

function buildFullPortalAuth() {
  return buildPortalAuth({ plugins: [twoFactor({ issuer: "Remit" }), buildPasskey()] })
}

function describeTables(options: BetterAuthOptions): Record<string, TableDescription> {
  return Object.fromEntries(
    Object.entries(getAuthTables(options)).map(([model, table]) => [
      model,
      {
        table: table.modelName,
        fields: Object.entries(table.fields)
          .map(([key, field]) => describeField(field.fieldName ?? key, field))
          .sort()
      }
    ])
  )
}

function describeField(name: string, field: DBFieldAttribute): string {
  const type = Array.isArray(field.type) ? field.type.join("|") : field.type
  const nullability = field.required ? "" : "?"
  const unique = field.unique ? " unique" : ""
  const reference = field.references
    ? ` -> ${field.references.model}.${field.references.field}`
    : ""

  return `${name}${nullability}: ${type}${unique}${reference}`
}

async function readCatalog(schema: string): Promise<CatalogRow[]> {
  return database.execute<CatalogRow>(sql`
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = ${schema}
    ORDER BY table_name, column_name
  `)
}

async function readIndexNames(schema: string): Promise<string[]> {
  const rows = await database.execute<{ indexname: string }>(sql`
    SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} ORDER BY indexname
  `)

  return rows.map((row) => row.indexname)
}

test("the workforce instance stores these models when every proof plugin is on", () => {
  const { auth } = buildFullWorkforceAuth()

  expect(describeTables(auth.options)).toMatchInlineSnapshot(`
    {
      "account": {
        "fields": [
          "accessToken?: string",
          "accessTokenExpiresAt?: date",
          "accountId: string",
          "createdAt: date",
          "idToken?: string",
          "password?: string",
          "providerId: string",
          "refreshToken?: string",
          "refreshTokenExpiresAt?: date",
          "scope?: string",
          "updatedAt: date",
          "userId: string -> user.id",
        ],
        "table": "account",
      },
      "invitation": {
        "fields": [
          "createdAt: date",
          "email: string",
          "expiresAt: date",
          "inviterId: string -> user.id",
          "organizationId: string -> organization.id",
          "role?: string",
          "status: string",
        ],
        "table": "invitation",
      },
      "jwks": {
        "fields": [
          "alg?: string",
          "createdAt: date",
          "crv?: string",
          "expiresAt?: date",
          "privateKey: string",
          "publicKey: string",
        ],
        "table": "jwks",
      },
      "member": {
        "fields": [
          "createdAt: date",
          "organizationId: string -> organization.id",
          "role: string",
          "userId: string -> user.id",
        ],
        "table": "member",
      },
      "oauthAccessToken": {
        "fields": [
          "authorizationCodeId?: string",
          "clientId: string -> oauthClient.clientId",
          "confirmation?: json",
          "createdAt?: date",
          "expiresAt?: date",
          "referenceId?: string",
          "refreshId?: string -> oauthRefreshToken.id",
          "requestedUserInfoClaims?: string[]",
          "resources?: string[]",
          "revoked?: date",
          "scopes: string[]",
          "sessionId?: string -> session.id",
          "token?: string unique",
          "userId?: string -> user.id",
        ],
        "table": "oauthAccessToken",
      },
      "oauthClient": {
        "fields": [
          "applicationType?: string",
          "backchannelLogoutSessionRequired?: boolean",
          "backchannelLogoutUri?: string",
          "clientCredentialsScopes?: string[]",
          "clientDiscoveryId?: string",
          "clientId: string unique",
          "clientSecret?: string",
          "contacts?: string[]",
          "createdAt?: date",
          "disabled?: boolean",
          "dpopBoundAccessTokens?: boolean",
          "enableEndSession?: boolean",
          "grantTypes?: string[]",
          "icon?: string",
          "jwks?: string",
          "jwksUri?: string",
          "metadata?: json",
          "name?: string",
          "policy?: string",
          "postLogoutRedirectUris?: string[]",
          "redirectUris: string[]",
          "referenceId?: string",
          "requirePKCE?: boolean",
          "responseTypes?: string[]",
          "scopes?: string[]",
          "skipConsent?: boolean",
          "softwareId?: string",
          "softwareStatement?: string",
          "softwareVersion?: string",
          "subjectType?: string",
          "tokenEndpointAuthMethod?: string",
          "tos?: string",
          "updatedAt?: date",
          "uri?: string",
          "userId?: string -> user.id",
        ],
        "table": "oauthClient",
      },
      "oauthClientAssertion": {
        "fields": [
          "expiresAt: date",
        ],
        "table": "oauthClientAssertion",
      },
      "oauthClientResource": {
        "fields": [
          "clientId: string -> oauthClient.clientId",
          "createdAt?: date",
          "metadata?: json",
          "resourceId: string -> oauthResource.identifier",
        ],
        "table": "oauthClientResource",
      },
      "oauthConsent": {
        "fields": [
          "clientId: string -> oauthClient.clientId",
          "createdAt?: date",
          "referenceId?: string",
          "requestedUserInfoClaims?: string[]",
          "resources?: string[]",
          "scopes: string[]",
          "updatedAt?: date",
          "userId?: string -> user.id",
        ],
        "table": "oauthConsent",
      },
      "oauthRefreshToken": {
        "fields": [
          "authTime?: date",
          "authorizationCodeId?: string",
          "clientId: string -> oauthClient.clientId",
          "confirmation?: json",
          "createdAt?: date",
          "expiresAt?: date",
          "referenceId?: string",
          "requestedUserInfoClaims?: string[]",
          "resources?: string[]",
          "revoked?: date",
          "rotatedAt?: date",
          "rotationReplayExpiresAt?: date",
          "rotationReplayResponse?: string",
          "scopes: string[]",
          "sessionId?: string -> session.id",
          "token: string unique",
          "userId: string -> user.id",
        ],
        "table": "oauthRefreshToken",
      },
      "oauthResource": {
        "fields": [
          "accessTokenTtl?: number",
          "allowedScopes?: string[]",
          "createdAt?: date",
          "customClaims?: json",
          "disabled?: boolean",
          "dpopBoundAccessTokensRequired?: boolean",
          "identifier: string unique",
          "metadata?: json",
          "name: string",
          "policyVersion?: number",
          "refreshTokenTtl?: number",
          "signingAlgorithm?: string",
          "signingKeyId?: string",
          "updatedAt?: date",
        ],
        "table": "oauthResource",
      },
      "organization": {
        "fields": [
          "createdAt: date",
          "logo?: string",
          "metadata?: string",
          "name: string",
          "slug: string unique",
        ],
        "table": "organization",
      },
      "passkey": {
        "fields": [
          "aaguid?: string",
          "backedUp: boolean",
          "counter: number",
          "createdAt?: date",
          "credentialID: string",
          "deviceType: string",
          "name?: string",
          "publicKey: string",
          "transports?: string",
          "userId: string -> user.id",
        ],
        "table": "passkey",
      },
      "scimConnectionBinding": {
        "fields": [
          "connectionId: string",
          "connectionKey: string unique",
          "createdAt: date",
          "decommissionBatchCount: number",
          "decommissionCompletedAt?: date",
          "decommissionCursorUserId?: string",
          "decommissionLeaseExpiresAt?: date",
          "decommissionLeaseId?: string",
          "decommissionReconciledUserCount: number",
          "decommissionRevision: number",
          "decommissionStatus: string",
          "decommissionedAt?: date",
          "provisioningDomainId: string",
        ],
        "table": "scimConnectionBinding",
      },
      "scimGroup": {
        "fields": [
          "connectionId: string",
          "createdAt: date",
          "displayName: string",
          "displayNameKey: string unique",
          "externalId?: string",
          "externalIdKey?: string unique",
          "orderKey: string unique",
          "provisioningDomainId: string",
          "revision: number",
          "updatedAt: date",
        ],
        "table": "scimGroup",
      },
      "scimGroupMember": {
        "fields": [
          "connectionId: string",
          "createdAt: date",
          "groupId: string -> scimGroup.id",
          "membershipKey: string unique",
          "scimUserId: string -> scimUser.id",
        ],
        "table": "scimGroupMember",
      },
      "scimIdentityTombstone": {
        "fields": [
          "connectionId: string",
          "deletedAt: date",
          "externalId: string",
          "externalIdKey: string unique",
          "profile: string",
          "provisioningDomainId: string",
          "userId: string -> user.id",
        ],
        "table": "scimIdentityTombstone",
      },
      "scimManagedConnection": {
        "fields": [
          "connectionId: string unique",
          "createdAt: date",
          "createdBy: string",
          "creationRequestId: string unique",
          "decommissionStartedAt?: date",
          "decommissionStartedBy?: string",
          "decommissionedAt?: date",
          "decommissionedBy?: string",
          "provisioningDomainId: string",
          "revision: number",
          "status: string",
        ],
        "table": "scimManagedConnection",
      },
      "scimManagedConnectionEvent": {
        "fields": [
          "actorId: string",
          "connectionRecordId: string -> scimManagedConnection.id",
          "createdAt: date",
          "credentialId?: string",
          "eventKey: string unique",
          "sequence: number",
          "type: string",
        ],
        "table": "scimManagedConnectionEvent",
      },
      "scimManagedCredential": {
        "fields": [
          "activeSlotKey: string unique",
          "connectionRecordId: string -> scimManagedConnection.id",
          "createdAt: date",
          "createdBy: string",
          "credentialId: string unique",
          "decommissionedAt?: date",
          "expiresAt: date",
          "hashVersion: string",
          "lastUsedAt?: date",
          "revokedAt?: date",
          "revokedBy?: string",
          "serializedScopes: string",
          "status: string",
          "tokenDigest: string",
        ],
        "table": "scimManagedCredential",
      },
      "scimProjectionGrant": {
        "fields": [
          "connectionId: string",
          "createdAt: date",
          "grantKey: string unique",
          "provisioningDomainId: string",
          "role: string",
          "scimUserId: string -> scimUser.id",
          "sourceId: string",
          "sourceKind: string",
          "sourceValue?: string",
          "updatedAt: date",
          "userId: string -> user.id",
        ],
        "table": "scimProjectionGrant",
      },
      "scimSubject": {
        "fields": [
          "createdAt: date",
          "profileSourceId?: string",
          "revision: number",
          "updatedAt: date",
          "userId: string unique -> user.id",
        ],
        "table": "scimSubject",
      },
      "scimUser": {
        "fields": [
          "active: boolean",
          "connectionId: string",
          "connectionUserKey: string unique",
          "createdAt: date",
          "displayName: string",
          "emailValueIndex: string",
          "externalId?: string",
          "externalIdKey?: string unique",
          "familyName?: string",
          "formattedName: string",
          "givenName?: string",
          "orderKey: string unique",
          "primaryEmail: string",
          "provisioningDomainId: string",
          "serializedAttributes?: string",
          "serializedEmails: string",
          "updatedAt: date",
          "userId: string -> user.id",
          "userName: string",
          "userNameKey: string unique",
          "workEmailValueIndex: string",
        ],
        "table": "scimUser",
      },
      "session": {
        "fields": [
          "activeOrganizationId?: string",
          "createdAt: date",
          "expiresAt: date",
          "ipAddress?: string",
          "token: string unique",
          "updatedAt: date",
          "userAgent?: string",
          "userId: string -> user.id",
        ],
        "table": "session",
      },
      "ssoProvider": {
        "fields": [
          "domain: string",
          "issuer: string",
          "oidcConfig?: string",
          "organizationId?: string",
          "providerId: string unique",
          "samlConfig?: string",
          "userId?: string -> user.id",
        ],
        "table": "ssoProvider",
      },
      "twoFactor": {
        "fields": [
          "backupCodes: string",
          "failedVerificationCount?: number",
          "lockedUntil?: date",
          "secret: string",
          "userId: string -> user.id",
          "verified?: boolean",
        ],
        "table": "twoFactor",
      },
      "user": {
        "fields": [
          "createdAt: date",
          "email: string unique",
          "emailVerified: boolean",
          "image?: string",
          "name: string",
          "twoFactorEnabled?: boolean",
          "updatedAt: date",
        ],
        "table": "user",
      },
      "verification": {
        "fields": [
          "createdAt: date",
          "expiresAt: date",
          "identifier: string",
          "updatedAt: date",
          "value: string",
        ],
        "table": "verification",
      },
    }
  `)
})

test("the portal instance stores every model in a portal table", () => {
  const { auth } = buildFullPortalAuth()

  expect(describeTables(auth.options)).toMatchInlineSnapshot(`
    {
      "account": {
        "fields": [
          "accessToken?: string",
          "accessTokenExpiresAt?: date",
          "accountId: string",
          "createdAt: date",
          "idToken?: string",
          "password?: string",
          "providerId: string",
          "refreshToken?: string",
          "refreshTokenExpiresAt?: date",
          "scope?: string",
          "updatedAt: date",
          "userId: string -> user.id",
        ],
        "table": "portal_account",
      },
      "passkey": {
        "fields": [
          "aaguid?: string",
          "backedUp: boolean",
          "counter: number",
          "createdAt?: date",
          "credentialID: string",
          "deviceType: string",
          "name?: string",
          "publicKey: string",
          "transports?: string",
          "userId: string -> user.id",
        ],
        "table": "portal_passkey",
      },
      "session": {
        "fields": [
          "createdAt: date",
          "expiresAt: date",
          "ipAddress?: string",
          "token: string unique",
          "updatedAt: date",
          "userAgent?: string",
          "userId: string -> user.id",
        ],
        "table": "portal_session",
      },
      "twoFactor": {
        "fields": [
          "backupCodes: string",
          "failedVerificationCount?: number",
          "lockedUntil?: date",
          "secret: string",
          "userId: string -> user.id",
          "verified?: boolean",
        ],
        "table": "portal_twoFactor",
      },
      "user": {
        "fields": [
          "createdAt: date",
          "email: string unique",
          "emailVerified: boolean",
          "image?: string",
          "name: string",
          "twoFactorEnabled?: boolean",
          "updatedAt: date",
        ],
        "table": "portal_user",
      },
      "verification": {
        "fields": [
          "createdAt: date",
          "expiresAt: date",
          "identifier: string",
          "updatedAt: date",
          "value: string",
        ],
        "table": "portal_verification",
      },
    }
  `)
})

test("creating and dropping the spike schema leaves the public schema unchanged", async () => {
  const workforce = buildFullWorkforceAuth()
  const portal = buildFullPortalAuth()
  const publicColumns = await readCatalog("public")
  const publicIndexes = await readIndexNames("public")

  await createSpikeSchema([workforce.tables, portal.tables])

  const spikeTables = new Set((await readCatalog(SPIKE_SCHEMA_NAME)).map((row) => row.table_name))

  await dropSpikeSchema()

  expect([...spikeTables].sort()).toEqual(
    [...Object.keys(workforce.tables), ...Object.keys(portal.tables)].sort()
  )
  expect(await readCatalog(SPIKE_SCHEMA_NAME)).toEqual([])
  expect(await readCatalog("public")).toEqual(publicColumns)
  expect(await readIndexNames("public")).toEqual(publicIndexes)
})
