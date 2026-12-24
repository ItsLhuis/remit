import { expect, test } from "vitest"

import { taxRateFormSchema } from "../schemas"

test.each([
  { typed: "0", stored: "0" },
  { typed: " 23.00 ", stored: "23" },
  { typed: "9.975", stored: "9.975" },
  { typed: "33.333333", stored: "33.333333" },
  { typed: "100", stored: "100" }
])("takes the percentage $typed as $stored", ({ typed, stored }) => {
  const result = taxRateFormSchema.safeParse({ name: "VAT", percentage: typed })

  expect(result.data?.percentage).toBe(stored)
})

test.each(["", "-1", "100.000001", "9.1234567", "1e1", "abc"])(
  "refuses the percentage %j",
  (percentage) => {
    const result = taxRateFormSchema.safeParse({ name: "VAT", percentage })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Tax rate percentage must be a number from 0 to 100 with at most 6 decimals."
    ])
  }
)
