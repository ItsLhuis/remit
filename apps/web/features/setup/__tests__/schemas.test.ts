import { expect, test } from "vitest"

import { businessProfileSchema } from "../schemas"

const validProfile = {
  businessName: "Acme Studio",
  businessEmail: "billing@example.com",
  businessTaxId: "VAT123",
  businessCountry: "US",
  defaultCurrency: "USD"
}

test.each(["ZZZ", "XAU", ""])("refuses the default currency %j", (defaultCurrency) => {
  const result = businessProfileSchema.safeParse({ ...validProfile, defaultCurrency })

  expect(result.error?.issues.map(({ message }) => message)).toEqual(["Select a currency."])
})

test("accepts a current default currency and a withdrawn one, which only the action can judge", () => {
  const results = ["USD", "BGN"].map((defaultCurrency) =>
    businessProfileSchema.safeParse({ ...validProfile, defaultCurrency })
  )

  expect(results.map(({ success }) => success)).toEqual([true, true])
})
