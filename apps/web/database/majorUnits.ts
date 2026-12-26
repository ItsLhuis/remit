import { inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm"

import { CURRENCIES, getAmountDigits, hasCurrencyDigits, toDecimalText } from "@remit/core"

type StoredScale = {
  codes: string[]
  // What one stored unit is in major units, such as 0.01.
  unit: SQL
}

// Most currencies share one scale, so that one is what every other code gets, and only the codes
// stored at another scale are listed. A code with no minor unit gets it too: no write accepts such
// a code, and a page that met one would fail to show its amount.
const [commonScale, ...otherScales] = listStoredScales()

// An amount in major units, for a query that sorts or filters rows of several currencies, where the
// same stored integer can be 500 JPY and 5.00 EUR. It is `compareAmounts` of `@remit/core` in SQL,
// and like it compares the numbers, not what they are worth.
//
// It multiplies by the unit, because a product of `numeric` is exact at any size, while a quotient
// of a large one is rounded to about sixteen digits.
export function toMajorUnitsSql(amount: SQLWrapper, currency: SQLWrapper): SQL<string> {
  if (otherScales.length === 0) return sql<string>`(${amount} * ${commonScale.unit})`

  const cases = otherScales.map(
    ({ codes, unit }) => sql`when ${inArray(currency, codes)} then ${unit}`
  )

  return sql<string>`(${amount} * case ${sql.join(cases, sql` `)} else ${commonScale.unit} end)`
}

// The scale that most currencies have comes first.
function listStoredScales(): StoredScale[] {
  const codes = CURRENCIES.map(({ code }) => code).filter(hasCurrencyDigits)
  const codesByDigits = Map.groupBy(codes, getAmountDigits)

  return Array.from(codesByDigits, ([digits, group]) => ({
    codes: group,
    unit: sql.raw(toDecimalText({ units: 1n, scale: digits }))
  })).sort((first, second) => second.codes.length - first.codes.length)
}
