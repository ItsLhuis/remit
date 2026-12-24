import { describe, expect, test } from "vitest"

import { z } from "zod"

import { refineAmounts } from "../amounts"

function listMessages(currency: string, value: string | null, tooLargeMessage?: string) {
  const schema = z
    .object({ rate: z.string().nullable() })
    .superRefine((values, context) =>
      refineAmounts(
        { currency, amounts: [{ path: ["rate"], value: values.rate }], tooLargeMessage },
        context
      )
    )

  return schema.safeParse({ rate: value }).error?.issues.map(({ message }) => message) ?? []
}

describe("refineAmounts", () => {
  // The number in the message comes from the scale amounts are stored at as well as from ISO 4217,
  // so what is checked is that a person who follows the message is accepted.
  test.each(["EUR", "KWD", "MGA", "CLF"])("names a limit that %s accepts", (currency) => {
    const [message = ""] = listMessages(currency, "1.11111")
    const limit = Number(/at most (\d+) decimals/.exec(message)?.[1])

    expect(message).toBe(`Amounts in ${currency} can have at most ${limit} decimals`)
    expect(listMessages(currency, `1.${"1".repeat(limit)}`)).toEqual([])
    expect(listMessages(currency, `1.${"1".repeat(limit + 1)}`)).toEqual([message])
  })

  test("says that a currency has no decimals when it has none", () => {
    expect(listMessages("JPY", "500.00")).toEqual(["Amounts in JPY cannot have decimals"])
    expect(listMessages("JPY", "500")).toEqual([])
  })

  test("says that an amount is too large in the words of the form when it has its own", () => {
    expect(listMessages("EUR", "90071992547409.92")).toEqual(["This amount is too large"])
    expect(listMessages("EUR", "90071992547409.92", "Too much")).toEqual(["Too much"])
  })

  test.each([
    { reason: "it was left out", currency: "EUR", value: null },
    { reason: "its own field refuses it", currency: "EUR", value: "abc" },
    { reason: "the currency has no minor unit", currency: "XAU", value: "12.345" },
    { reason: "the currency is unknown", currency: "ZZZ", value: "12.345" }
  ])("says nothing about an amount when $reason", ({ currency, value }) => {
    expect(listMessages(currency, value)).toEqual([])
  })
})
