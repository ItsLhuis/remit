import { getCurrencyDigits } from "./currencies"
import {
  type Decimal,
  isDecimalText,
  multiplyDecimals,
  parseDecimal,
  powerOfTen,
  rescaleDecimal,
  roundQuotient,
  toDecimalText,
  toPlainDecimal
} from "./decimal"

const STORED_AMOUNT_DIGITS = 2

// The most decimals each value may have. A longer one is refused, because rounding it here would
// price a value nobody wrote.
export const QUANTITY_DECIMALS = 6
export const UNIT_PRICE_DECIMALS = 10
export const PERCENTAGE_DECIMALS = 6

// The most digits each value may have before the decimal point. With the decimals above, these are
// the limits of the `numeric` columns that store it, and
// `apps/web/database/__tests__/decimalColumns.test.ts` keeps the two the same.
export const QUANTITY_WHOLE_DIGITS = 14
export const UNIT_PRICE_WHOLE_DIGITS = 18
export const PERCENTAGE_WHOLE_DIGITS = 3

// The scale amounts are stored at, and the only place a helper reads it from. It is not the number
// of decimals a currency has, which is `getCurrencyDigits`: 500 JPY is stored as 50000 and shown
// with none.
export function getAmountDigits(currency: string): number {
  // Called for its refusal: an amount in a currency with no minor unit has no scale to read it at.
  getCurrencyDigits(currency)

  return STORED_AMOUNT_DIGITS
}

// The most decimals a typed amount may have, trailing zeros aside. It is what to tell a person whose
// amount has too many, so it is the smaller of what the currency has and what the stored scale
// holds: 1.255 has as many decimals as KWD, and hundredths still cannot hold it.
export function getTypedAmountDigits(currency: string): number {
  return Math.min(getCurrencyDigits(currency), getAmountDigits(currency))
}

// Whether the text is an amount at all. How many decimals it may have and how large it may be follow
// the currency, which `getAmountRefusal` takes.
export function isAmountText(value: string): boolean {
  return isDecimalText(value) && !value.startsWith("-")
}

export type AmountRefusal = "malformed" | "tooManyDecimals" | "tooLarge"

// Why `parseAmountToCents` gives null for a typed amount, so that a message can say what to change.
// Null when it can be stored.
export function getAmountRefusal(value: string, currency: string): AmountRefusal | null {
  const typed = parseAmountInCurrency(value.trim(), currency)

  return "refusal" in typed ? typed.refusal : null
}

export function parseAmountToCents(value: string, currency: string): number | null {
  const typed = parseAmountInCurrency(value.trim(), currency)

  return "amount" in typed ? typed.amount : null
}

// For an amount that a schema has already accepted. It throws where `parseAmountToCents` gives null,
// because a caller that stores the result would take null for "no amount" and drop the discount or
// the rate that was typed.
export function requireAmount(value: string, currency: string): number {
  const amount = parseAmountToCents(value, currency)

  if (amount === null) throw new Error(`Not an amount that ${currency} can store: "${value}"`)

  return amount
}

export function isQuantity(value: string): boolean {
  const quantity = parseDecimal(value, {
    scale: QUANTITY_DECIMALS,
    wholeDigits: QUANTITY_WHOLE_DIGITS
  })

  return quantity !== null && quantity.units > 0n
}

// A unit price is in major units and may be below one minor unit, so unlike an amount it needs no
// currency to be read.
export function isUnitPrice(value: string): boolean {
  const unitPrice = parseDecimal(value, {
    scale: UNIT_PRICE_DECIMALS,
    wholeDigits: UNIT_PRICE_WHOLE_DIGITS
  })

  return unitPrice !== null && unitPrice.units >= 0n
}

export function isPercentage(value: string): boolean {
  const percentage = parsePercentage(value)

  return percentage !== null && percentage.units <= 100n * powerOfTen(percentage.scale)
}

// A markup is a percentage that can be more than 100. Only its column bounds it, below 1000.
export function isMarkup(value: string): boolean {
  return parsePercentage(value) !== null
}

// The `readTyped` functions read a value for a total shown while a form is filled in, long before
// the value is valid. What they return is always something the operations below accept: a value that
// cannot be read, a negative one included, reads as zero. Whether a value may be saved is for
// `isQuantity`, `isUnitPrice`, `isPercentage` and `getAmountRefusal` to say.
export function readTypedQuantity(value = ""): string {
  return readTypedDecimal(value, QUANTITY_DECIMALS)
}

export function readTypedPercentage(value = ""): string {
  const percentage = readTypedDecimal(value, PERCENTAGE_DECIMALS)

  return isPercentage(percentage) ? percentage : "100"
}

export function readTypedUnitPrice(value = ""): string {
  return readTypedDecimal(value, UNIT_PRICE_DECIMALS)
}

// An amount too large to hold reads as the largest there is, so a discount that takes everything off
// still does after one digit more.
export function readTypedAmount(value: string | undefined, currency: string): number {
  const typed = parseAmountInCurrency((value ?? "").trim(), currency)

  if ("amount" in typed) return typed.amount

  return typed.refusal === "tooLarge" ? Number.MAX_SAFE_INTEGER : 0
}

export function formatCentsForInput(cents: number | null, currency: string): string {
  return cents === null ? "" : toMajorUnits(cents, currency)
}

// For a cell of a CSV file, which is summed and so keeps the point as its separator whatever the
// locale. The total of a report can pass the safe integer range when no amount in it does, and is
// written as the page shows it, where `toMajorUnits` would fail the export.
export function formatCentsForFile(cents: number, currency: string): string {
  return toMajorUnitsText(BigInt(cents), currency)
}

// Shows at least the decimals the currency has, as `formatUnitPrice` does, and every other one the
// price has. `isUnitPrice` accepts the text back.
export function formatUnitPriceForInput(unitPrice: string, currency: string): string {
  const price = toDecimal(unitPrice, UNIT_PRICE_DECIMALS)
  const padded = rescaleDecimal(price, getCurrencyDigits(currency))

  return padded ? toDecimalText(padded) : toPlainDecimal(unitPrice)
}

// Written with the decimals the currency has, which is what `parseAmountToCents` reads back. An
// amount that needs more keeps them: 500.50 stored in JPY stays "500.50", which the parser refuses,
// because "501" in an input would save an amount nobody typed.
export function toMajorUnits(amount: number, currency: string): string {
  return toMajorUnitsText(toExactAmount(amount), currency)
}

// Keeps the number that was typed, not its worth: 50.00 an hour in EUR becomes 50 in JPY. Null when
// the scale of the other currency cannot hold that number.
export function rescaleAmount(
  amount: number,
  { from, to }: { from: string; to: string }
): number | null {
  const stored = { units: toExactAmount(amount), scale: getAmountDigits(from) }
  const rescaled = rescaleDecimal(stored, getAmountDigits(to))

  return rescaled && toSafeAmount(rescaled.units)
}

export type CurrencyAmount = {
  amount: number
  currency: string
}

// Compares the numbers in major units, not what they are worth: 500 JPY is more than 5.00 EUR. The
// sign is the one `sort` expects. `apps/web/database/majorUnits.ts` is its counterpart in SQL.
//
// It takes totals beyond the safe integer range, because a summary adds up amounts that are each
// valid, and refusing their sum here would take down the page that shows it.
export function compareAmounts(left: CurrencyAmount, right: CurrencyAmount): number {
  const leftUnits = BigInt(left.amount) * powerOfTen(getAmountDigits(right.currency))
  const rightUnits = BigInt(right.amount) * powerOfTen(getAmountDigits(left.currency))

  return Number(leftUnits - rightUnits)
}

export type CurrencyTotal = {
  currency: string
  totalCents: number
}

// One total for each currency, the largest first, for a summary that leads with one of them. The
// totals are never added up, because Remit holds no exchange rates.
export function rankCurrencyTotals(totals: ReadonlyMap<string, number>): CurrencyTotal[] {
  return Array.from(totals, ([currency, totalCents]) => ({ currency, totalCents })).sort(
    (first, second) =>
      compareAmounts(
        { amount: second.totalCents, currency: second.currency },
        { amount: first.totalCents, currency: first.currency }
      )
  )
}

// A float, for the length of a bar or a figure that is rounded anyway. Nothing may be computed or
// stored from it.
export function approximateMajorUnits(amount: number, currency: string): number {
  return amount / 10 ** getAmountDigits(currency)
}

// A class of its own because a user can type an amount too large to hold, so a caller has to tell it
// from a fault in the code.
export class UnsafeAmountError extends Error {}

// Throws rather than returning the nearest number: past 2^53 a `number` skips integers, so the
// amount would change without a trace. It takes text because that is how the driver returns a
// `bigint` column and an SQL sum.
export function toSafeAmount(value: bigint | number | string): number {
  const amount = Number(
    typeof value === "string" ? parseDecimal(value, { scale: 0 })?.units : value
  )

  // Infinity counts as too large, not as a fault: it is the `number` of an integer past about
  // 1.8e308, which a user can type.
  if (Math.abs(amount) > Number.MAX_SAFE_INTEGER) {
    throw new UnsafeAmountError(`Amount is not a safe integer: "${value}"`)
  }

  if (!Number.isInteger(amount)) throw new Error(`Amount is not an integer: "${value}"`)

  return amount
}

// The unit price is in major units and `digits` is the number of decimals of the amount returned.
// The product is exact, so this is the only rounding between what was typed and the amount.
export function priceLine(
  { quantity, unitPrice }: { quantity: string; unitPrice: string },
  digits: number
): number {
  const price = multiplyDecimals(
    toDecimal(quantity, QUANTITY_DECIMALS),
    toDecimal(unitPrice, UNIT_PRICE_DECIMALS)
  )

  return toSafeAmount(roundQuotient(price.units * powerOfTen(digits), powerOfTen(price.scale)))
}

export function calculatePercentage(amount: number, percentage: string): number {
  const { units, scale } = toDecimal(percentage, PERCENTAGE_DECIMALS)

  return toSafeAmount(roundQuotient(toExactAmount(amount) * units, 100n * powerOfTen(scale)))
}

// The ratio comes as two integers, such as seconds over 3,600, because dividing them first would
// round before the multiplication.
export function prorateAmount(amount: number, numerator: number, denominator: number): number {
  return toSafeAmount(roundQuotient(toExactAmount(amount) * BigInt(numerator), BigInt(denominator)))
}

// Largest-remainder allocation. Flooring every share leaves the total short by less than one unit
// per line, so the shortfall goes out one unit at a time to the largest dropped fractions, a tie
// going to the earlier line. Every fraction has the same denominator, so comparing the integer
// remainders is exact where comparing floats picks the wrong line.
//
// The shares always add up to the amount. An amount above zero is refused when every weight is
// zero, because shares of zero would drop it without a trace. A free document has such weights too,
// but its amount is zero.
export function allocateAmount(amount: number, weights: readonly number[]): number[] {
  const exactAmount = toAllocatable(amount)
  const exactWeights = weights.map(toAllocatable)
  const totalWeight = exactWeights.reduce((total, weight) => total + weight, 0n)

  if (exactAmount === 0n) return weights.map(() => 0)
  if (totalWeight === 0n) throw new Error(`No weight to allocate the amount over: "${amount}"`)

  const shares = exactWeights.map((weight) => (weight * exactAmount) / totalWeight)
  const leftover = exactAmount - shares.reduce((total, share) => total + share, 0n)

  const raisedLines = exactWeights
    .map((weight, index) => ({ index, remainder: (weight * exactAmount) % totalWeight }))
    .sort((a, b) => Number(b.remainder - a.remainder) || a.index - b.index)
    .slice(0, Number(leftover))
    .map(({ index }) => index)

  return shares.map((share, index) =>
    toSafeAmount(raisedLines.includes(index) ? share + 1n : share)
  )
}

function parsePercentage(value: string): Decimal | null {
  const percentage = parseDecimal(value, {
    scale: PERCENTAGE_DECIMALS,
    wholeDigits: PERCENTAGE_WHOLE_DIGITS
  })

  return percentage && percentage.units >= 0n ? percentage : null
}

// The text may have the decimals the currency has, and the amount must then fit the scale it is
// stored at. The two are separate checks because the scale can be the smaller: 1.255 is a valid KWD
// amount that hundredths cannot hold.
function parseAmountInCurrency(
  value: string,
  currency: string
): { amount: number } | { refusal: AmountRefusal } {
  const digits = getCurrencyDigits(currency)

  if (!isAmountText(value)) return { refusal: "malformed" }

  const typed = parseDecimal(value, { scale: digits })
  const stored = typed && rescaleDecimal(typed, getAmountDigits(currency))

  if (!stored) return { refusal: "tooManyDecimals" }

  const amount = Number(stored.units)

  return Number.isSafeInteger(amount) ? { amount } : { refusal: "tooLarge" }
}

function toMajorUnitsText(units: bigint, currency: string): string {
  const stored = { units, scale: getAmountDigits(currency) }

  return toDecimalText(rescaleDecimal(stored, getCurrencyDigits(currency)) ?? stored)
}

// "1." is on the way to "1.5", so it reads as 1 and the total does not drop to zero in between.
function readTypedDecimal(value: string, maxDecimals: number): string {
  const typed = value.trim().replace(/\.$/, "")
  const decimal = parseDecimal(typed, { scale: maxDecimals })

  return decimal && decimal.units > 0n ? typed : "0"
}

function toDecimal(value: string, maxDecimals: number): Decimal {
  const decimal = parseDecimal(value, { scale: maxDecimals })

  if (!decimal) {
    throw new Error(`Not a plain decimal of at most ${maxDecimals} decimals: "${value}"`)
  }

  return decimal
}

function toExactAmount(amount: number): bigint {
  return BigInt(toSafeAmount(amount))
}

function toAllocatable(value: number): bigint {
  if (value < 0) throw new Error(`Cannot allocate a negative amount or weight: "${value}"`)

  return toExactAmount(value)
}
