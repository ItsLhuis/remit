import { expect, test } from "vitest"

import { convertLeadSchema } from "../schemas"

const formInput = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Acme",
  currency: "eur"
}

test("normalises the currency of the new client to upper case", () => {
  expect(convertLeadSchema.parse(formInput).currency).toBe("EUR")
})

test.each(["ZZZ", "XAU", ""])("refuses the currency %j, which has no minor unit", (currency) => {
  const result = convertLeadSchema.safeParse({ ...formInput, currency })

  expect(result.error?.issues.map(({ message }) => message)).toEqual([
    "Select a valid ISO 4217 currency."
  ])
})

test("accepts a withdrawn currency, which only the action can judge", () => {
  expect(convertLeadSchema.safeParse({ ...formInput, currency: "BGN" }).success).toBe(true)
})
