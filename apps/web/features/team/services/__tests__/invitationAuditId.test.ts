import { expect, test } from "vitest"

import { toInvitationAuditId } from "../invitationAuditId"

const invitationId = "00000000-0000-4000-8000-000000000405"

test("names an invitation by the lowercase hex SHA-256 of its id", () => {
  expect(toInvitationAuditId(invitationId)).toBe(
    "7e0f2ad9a615fa7153317b9b60f127ee6aa547a79fec46886c888d74f7bdac85"
  )
})

test("never contains the invitation id it names", () => {
  expect(toInvitationAuditId(invitationId)).not.toContain(invitationId)
})
