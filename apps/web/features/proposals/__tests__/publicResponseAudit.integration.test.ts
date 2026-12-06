import { and, eq } from "drizzle-orm"

import { beforeEach, expect, test, vi } from "vitest"

import { mintPublicToken } from "@/lib/publicToken"

import { auditLogs, proposalOtps, proposals } from "@/database/schema"

import {
  makeClient,
  makeLineItem,
  makeProject,
  makeProposal,
  makeProposalOtp,
  makeSettings,
  publicTokenOf
} from "@/tests/factories"
import { database } from "@/tests/integration/database"

import { requestProposalOtp, verifyProposalOtp } from "../publicResponse"

const mocks = vi.hoisted(() => ({
  auditInsertFailure: vi.fn(),
  sendTransactionalEmail: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}))

// The real writer, with a hook that can make one insert fail, so a test can show the response and
// its entry commit together or not at all.
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>()

  return {
    ...actual,
    writeAuditEntry: async (...args: Parameters<typeof actual.writeAuditEntry>) => {
      mocks.auditInsertFailure()

      await actual.writeAuditEntry(...args)
    }
  }
})

vi.mock("@/lib/events", () => ({
  emit: vi.fn()
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock("@/features/email/server", () => ({
  sendTransactionalEmail: mocks.sendTransactionalEmail
}))

const clientEmail = "client@example.com"

const context = { token: "", ipAddress: "203.0.113.7", userAgent: "Mozilla/5.0" }

async function makeSentProposal() {
  const client = await makeClient({ email: clientEmail })
  const project = await makeProject({ clientId: client.id })

  const proposal = await makeProposal({
    projectId: project.id,
    status: "sent",
    publicToken: mintPublicToken(),
    issuedAt: new Date("2026-07-01T10:00:00.000Z"),
    totalCents: 100000
  })

  await makeLineItem({ proposalId: proposal.id })

  return { proposal }
}

function requestContext(token: string) {
  return { ...context, token }
}

beforeEach(async () => {
  vi.clearAllMocks()

  mocks.sendTransactionalEmail.mockResolvedValue(undefined)

  await makeSettings({ businessName: "Studio Remit" })
})

test("audits the acceptance as the proposal's link after a verified code, with no email or token", async () => {
  const { proposal } = await makeSentProposal()

  const otp = await makeProposalOtp({
    proposalId: proposal.id,
    email: clientEmail,
    code: "123456"
  })

  await verifyProposalOtp(
    { action: "accept", email: clientEmail, code: "123456", rejectionReason: "" },
    requestContext(publicTokenOf(proposal))
  )

  const [entry] = await database
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.event, "proposal.accepted"), eq(auditLogs.targetEntityId, proposal.id)))

  expect(entry).toMatchObject({
    actorType: "public_link",
    actorId: proposal.id,
    authMethod: "link_otp",
    actorUserId: null,
    targetEntityType: "proposal",
    metadata: { action: "accept", otpId: otp.id },
    ipAddress: "203.0.113.7",
    userAgent: "Mozilla/5.0"
  })
  expect(JSON.stringify(entry)).not.toContain(clientEmail)
  expect(JSON.stringify(entry)).not.toContain(publicTokenOf(proposal))
})

test("keeps the proposal sent and the code unspent when its audit entry cannot be written", async () => {
  const { proposal } = await makeSentProposal()

  await makeProposalOtp({ proposalId: proposal.id, email: clientEmail, code: "123456" })

  mocks.auditInsertFailure.mockImplementationOnce(() => {
    throw new Error("audit insert refused")
  })

  const result = await verifyProposalOtp(
    { action: "accept", email: clientEmail, code: "123456", rejectionReason: "" },
    requestContext(publicTokenOf(proposal))
  )

  const [row] = await database.select().from(proposals).where(eq(proposals.id, proposal.id))
  const [otp] = await database
    .select()
    .from(proposalOtps)
    .where(eq(proposalOtps.proposalId, proposal.id))

  expect(result).toEqual({ error: expect.any(String) })
  expect(row).toMatchObject({ status: "sent", respondedByEmail: null, lockedAt: null })
  expect(otp?.usedAt).toBeNull()
})

test("audits a code request as the proposal's link, with no email", async () => {
  const { proposal } = await makeSentProposal()

  await requestProposalOtp(
    { action: "accept", email: clientEmail },
    requestContext(publicTokenOf(proposal))
  )
  await requestProposalOtp(
    { action: "accept", email: "stranger@example.com" },
    requestContext(publicTokenOf(proposal))
  )

  const entries = await database
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.event, "proposal.otp.requested"))
    .orderBy(auditLogs.seq)

  expect(entries).toEqual([
    expect.objectContaining({
      actorType: "public_link",
      actorId: proposal.id,
      authMethod: "link",
      metadata: { projectId: proposal.projectId, action: "accept", delivered: true }
    }),
    expect.objectContaining({
      actorType: "public_link",
      actorId: proposal.id,
      authMethod: "link",
      metadata: {
        projectId: proposal.projectId,
        action: "accept",
        delivered: false,
        reason: "recipient_mismatch"
      }
    })
  ])
  expect(JSON.stringify(entries)).not.toContain(clientEmail)
  expect(JSON.stringify(entries)).not.toContain("stranger@example.com")
})
