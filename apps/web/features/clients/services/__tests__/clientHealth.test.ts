import { expect, test } from "vitest"

import { getClientHealth } from "../clientHealth"

test("returns owing when the client owes anything", () => {
  const health = getClientHealth({ isOwing: true, invoiceCount: 2 })

  expect(health).toBe("owing")
})

test("returns settled when nothing is owed but invoices exist", () => {
  const health = getClientHealth({ isOwing: false, invoiceCount: 3 })

  expect(health).toBe("settled")
})

test("returns dormant when nothing is owed and there are no invoices", () => {
  const health = getClientHealth({ isOwing: false, invoiceCount: 0 })

  expect(health).toBe("dormant")
})
