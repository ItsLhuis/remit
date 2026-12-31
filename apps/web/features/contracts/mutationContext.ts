import { revalidatePath } from "next/cache"

import { headers } from "next/headers"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toSessionAuditEntry, type SessionAuditEntry } from "@/lib/auth/auditContext"
import { getCurrentRole, type Role } from "@/lib/auth/session"

import { logger } from "@/lib/logger"

import { getIpAddress } from "@/lib/utils"

// The session, role, and audit plumbing every contract mutation shares, kept beside mutations.ts
// rather than inside it because a "use server" module may export nothing but async functions - the
// error class and the write-context types below could not live there.
export type ContractWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

export type ContractWriteGate = { context: ContractWriteContext } | { error: string }

export type ContractActionErrorContext = {
  action: string
  userId: string | null
  contractId?: string
  fallbackMessage: string
}

// A failure the user is meant to read: thrown to unwind whatever the action was midway through and
// caught by handleContractActionError, which passes the message straight back rather than logging it
// as an incident.
export class ExpectedContractError extends Error {}

// Five named gates over one implementation: an assistant may draft and revise a contract, but
// issuing it to a counterparty, withdrawing the link it was issued on, ending it, and destroying it
// are owner-only. The names are what
// `doctor.config.ts` registers as server auth functions, so each call site stays greppable to its
// privilege level.
export function requireContractWrite(): Promise<ContractWriteGate> {
  return requireContractRole(["owner", "assistant"])
}

export function requireContractSend(): Promise<ContractWriteGate> {
  return requireContractRole(["owner"])
}

export function requireContractTerminate(): Promise<ContractWriteGate> {
  return requireContractRole(["owner"])
}

export function requireContractDelete(): Promise<ContractWriteGate> {
  return requireContractRole(["owner"])
}

// Owner-only, on the same footing as sending: rotating or revoking a link changes what a signer can
// still open, which is a transmit decision rather than a draft edit.
export function requireContractPublicLink(): Promise<ContractWriteGate> {
  return requireContractRole(["owner"])
}

export type ContractParentIds = {
  projectId: string | null
  clientId: string | null
}

// A contract is reachable from the top-level list, its own detail route, and the project
// and client it names, so all of them go stale on a write. The project path is conditional because a
// contract may have none; its client is always there (`chk_contracts_parent` and
// `chk_contracts_project_requires_client`), and that condition only narrows the nullable column.
export function revalidateContractPaths(contract: { id: string } & ContractParentIds): void {
  revalidatePath("/contracts")
  revalidatePath(`/contracts/${contract.id}`)

  if (contract.projectId) revalidatePath(`/projects/${contract.projectId}`)
  if (contract.clientId) revalidatePath(`/clients/${contract.clientId}`)
}

export function toContractAuditEntry(
  context: ContractWriteContext,
  contractId: string
): SessionAuditEntry {
  return toSessionAuditEntry(context, { type: "contract", id: contractId })
}

export function handleContractActionError(
  error: unknown,
  { action, userId, contractId, fallbackMessage }: ContractActionErrorContext
): { error: string } {
  if (error instanceof ExpectedContractError) return { error: error.message }

  logger.error({ action, userId, contractId, err: error }, "Contract action failed")

  return { error: fallbackMessage }
}

async function requireContractRole(allowed: Role[]): Promise<ContractWriteGate> {
  const gate = await getContractActionContext()

  if ("error" in gate) return gate

  if (!allowed.includes(gate.context.role)) return { error: t("errors.forbidden") }

  return gate
}

async function getContractActionContext(): Promise<ContractWriteGate> {
  const requestHeaders = await headers()
  const session = await auth.api.getSession({ headers: requestHeaders })

  if (!session) return { error: t("errors.unauthorized") }

  const role = await getCurrentRole({ headers: requestHeaders, userId: session.user.id })

  if (!isRole(role)) return { error: t("errors.forbidden") }

  return {
    context: {
      userId: session.user.id,
      sessionId: session.session.id,
      role,
      ipAddress: getIpAddress(requestHeaders),
      userAgent: requestHeaders.get("user-agent")
    }
  }
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}
