# Money and Date Rules

Money and dates are parsed, computed and formatted through shared helpers in `packages/core`, never
with ad-hoc `Intl` calls or floating-point math scattered across features. Storage rules, and which
record gives an amount its currency, live in `database.md` ("Money"); this file covers how the
values move and render at the application boundary.

## Money is integer minor units

An amount is an integer in the minor unit that ISO 4217 gives its currency: 12.34 EUR is `1234`, 500
JPY is `500` and 1.250 KWD is `1250`. The names say `Cents` whatever the currency.

- An amount means nothing without its currency. The two travel together through queries, services
  and props, and every helper that reads or writes an amount takes the currency.
- `getAmountDigits(currency)` in `packages/core/money.ts` is the one owner of the scale. Never
  multiply or divide an amount by 100, or by any power of ten of your own. `toMajorUnits` gives the
  decimal text of an amount.
- Never add amounts of different currencies: Remit holds no exchange rates. Total each currency
  apart, order the totals with `rankCurrencyTotals` and compare two amounts with `compareAmounts`.
  Both compare the number a person reads, not the stored integer, which is 500 for 500 JPY and for
  5.00 EUR.

## Compute with the core operations

Derive money in pure `services/` (see `architecture.md`) with the operations of
`packages/core/money.ts`, as `apps/web/features/invoices/services/calculateInvoiceTotal.ts` does.
Each is exact and rounds once, half away from zero. Rounding a float by hand loses a cent: 0.29
units at 0.50 EUR come to 0.14 instead of 0.15.

| Need                                                 | Operation                                       |
| ---------------------------------------------------- | ----------------------------------------------- |
| A line from its quantity and its unit price          | `priceLine({ quantity, unitPrice }, digits)`    |
| A tax, a discount, a markup or another percentage    | `calculatePercentage(amount, percentage)`       |
| A share by two integers, such as seconds over 3,600  | `prorateAmount(amount, numerator, denominator)` |
| An amount split over lines that must add up to it    | `allocateAmount(amount, weights)`               |
| The same number in another currency, null if inexact | `rescaleAmount(amount, { from, to })`           |
| The sign that sorts two amounts of any currencies    | `compareAmounts(left, right)`                   |

- Round each value once and add up the rounded values, so the lines a reader sees make the total.
- When no operation fits, add one to `packages/core/money.ts` on `roundQuotient`, with its tests.
- An operation whose result a number cannot hold throws `UnsafeAmountError`. A plain sum does not,
  so a total that is stored goes through `toSafeAmount`. An action answers the error with a message
  about what was typed. A `StoredAmountError` is a fault in what is stored: the action logs it and
  gives its general message.
- `approximateMajorUnits` returns a float, for the length of a bar. Never compute or store from it.

## Quantities, unit prices and percentages are decimal text

They are `numeric` columns and stay decimal strings from the control to the column, and from the
column to the operation or the formatter. Never turn one into a number to compute or store it. A
unit price is in major units and can be below one minor unit, so it is not an amount.

PostgreSQL pads what it returns with zeros. The formatters drop them; elsewhere use
`toPlainDecimal`, or `normalizeDecimal` for a column that can be null.

## Typed amounts are stored exactly or refused

A schema keeps an amount as the text that was typed. Where it is checked depends on who knows the
currency. `refineAmounts`, `convertTypedAmount` and `revalidateAmounts` come from `@/lib/utils`
(`apps/web/lib/utils/amounts.ts`), and every other helper named here from `@remit/core`:

- **The form names its currency**: the schema checks the amounts with `refineAmounts`, so the
  message is on the field, and the action converts with `requireAmount`
  (`apps/web/features/expenses/schemas.ts` and its `mutations.ts`). The form calls
  `revalidateAmounts` when its currency changes, because react-hook-form checks again only the field
  that changed (`apps/web/features/expenses/components/ExpenseForm/ExpenseForm.tsx`).
- **The amount takes the currency of another record**: the schema checks only `isAmountText`. The
  action reads the currency from the database, never from the request, and converts with
  `convertTypedAmount` (`apps/web/features/projects/mutations.ts`).

`parseAmountToCents` gives null for an amount it refuses, and null in a column means that no amount
was set. Never store the one as the other: a refused amount is an error with a message.

`isQuantity`, `isUnitPrice`, `isPercentage` and `isMarkup` refuse a value that their column cannot
hold exactly. Nothing is rounded to make it fit. The live totals of a form read unfinished input
with `readTypedQuantity` and the functions beside it.

## A chosen currency is checked twice

- **The schema** accepts any code that has a minor unit (`hasCurrencyDigits`), because every helper
  that is given another one throws.
- **The action** refuses a code that a user cannot choose, such as a withdrawn one
  (`isSelectableCurrency`), unless the stored row already holds it: a record keeps a currency that
  was withdrawn after it was chosen. Compare with the row that the write itself reads, never with
  what the request says about it.

`apps/web/features/expenses/schemas.ts` and its `mutations.ts` show both.

## Format at the boundary through `@remit/core`

Display formatting uses the locale-aware helpers in `packages/core/format.ts`, exported from
`@remit/core`. Reach for these instead of constructing `new Intl.NumberFormat` or
`new Intl.DateTimeFormat` in a feature component. `Intl` has decimals of its own for some
currencies, none for HUF where ISO 4217 gives two, so the helpers state them from the table.

| Need                                  | Helper                                                            |
| ------------------------------------- | ----------------------------------------------------------------- |
| Amount                                | `formatCurrency(cents, currency, locale)`                         |
| Amount in little room                 | `formatCompactCurrency(cents, currency, locale)`                  |
| Unit price, with every decimal it has | `formatUnitPrice(unitPrice, currency, locale)`                    |
| Quantity                              | `formatQuantity(quantity, locale)`                                |
| Percentage, without its sign          | `formatPercentage(percentage, locale)`                            |
| Count or ratio                        | `formatNumber`, `formatCompactNumber`                             |
| Seconds as decimal hours              | `formatHours(seconds, locale)`                                    |
| Amount or unit price in an input      | `formatCentsForInput(cents, currency)`, `formatUnitPriceForInput` |
| Amount in a CSV cell                  | `formatCentsForFile(cents, currency)`                             |
| Hours in a CSV cell or a quantity     | `formatHundredthHours(hundredths)`                                |
| Date and time                         | `formatDate(date, { locale, timeZone })`                          |
| Date only                             | `formatDay(date, locale, timeZone)`                               |
| File size                             | `formatBytes(bytes, locale)`                                      |

```ts
// Good - shared, locale-aware formatter
import { formatCurrency } from "@remit/core"

formatCurrency(invoice.totalCents, invoice.currency, locale)

// Bad - inline Intl drifts from the shared formatters, and this one shows 500 JPY as 5
new Intl.NumberFormat(locale, { style: "currency", currency }).format(invoice.totalCents / 100)
```

When a needed format does not exist, add a named formatter to `packages/core/format.ts` and export
it rather than inlining `Intl` at the call site (see helper discipline in `code-style.md`). A
genuinely one-off `Intl` use that shows no money, inside a UI primitive in
`apps/web/components/ui/`, may stay local when no shared formatter fits; leave a short comment when
it does.

## Dates are stored in UTC, formatted with a locale and time zone

Timestamps are stored with time zone in UTC (see `database.md`). Format them for display by passing
the instance's `locale` and `defaultTimezone` (from settings) to `formatDate`. Compute date math —
windows, next-run dates, reporting ranges — in pure `services/` using explicit UTC construction such
as `Date.UTC(...)`; never derive a scheduling or reporting date inside a component.

A locale and a time zone always accompany a formatted date, and the ISO 4217 currency code always
accompanies a formatted amount. Formatting without a locale or a time zone silently falls back to
the server's defaults.
