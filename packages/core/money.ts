import { getCurrencyDigits } from "./currencies"
import {
  type Decimal,
  multiplyDecimals,
  parseDecimal,
  powerOfTen,
  rescaleDecimal,
  roundQuotient,
  toDecimalText
} from "./decimal"

const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/

const STORED_AMOUNT_DIGITS = 2

// The most decimals each value may have. A longer one is refused, because rounding it here would
// price a value nobody wrote.
export const QUANTITY_DECIMALS = 6
export const UNIT_PRICE_DECIMALS = 10
export const PERCENTAGE_DECIMALS = 6

// The scale amounts are stored at, and the only place a helper given a currency reads it from.
// Given none, `parseAmountToCents`, `isValidAmount` and `formatCentsForInput` assume two decimals.
// The scale is not the number of decimals a currency has, which is `getCurrencyDigits`: 500 JPY is
// stored as 50000 and shown with none.
export function getAmountDigits(currency: string): number {
  // Called for its refusal: an amount in a currency with no minor unit has no scale to read it at.
  getCurrencyDigits(currency)

  return STORED_AMOUNT_DIGITS
}

export function isValidAmount(value: string, currency?: string): boolean {
  const normalized = value.trim()

  if (normalized === "") return true
  if (currency !== undefined) return parseAmountToCents(normalized, currency) !== null

  return AMOUNT_PATTERN.test(normalized)
}

// Parses digit-by-digit rather than multiplying the parsed float by 100: `Number("8.20") * 100`
// is 819.9999999999999, so the obvious one-liner silently loses a cent on some inputs. The
// right-padded slice turns "2" into 20 cents and "20" into 20 cents, which the pattern's 1-2
// fraction digits are the only cases to cover.
export function parseAmountToCents(value: string, currency?: string): number | null {
  const normalized = value.trim()

  if (currency !== undefined) return parseAmountInCurrency(normalized, currency)
  if (!AMOUNT_PATTERN.test(normalized)) return null

  const [whole, fraction = ""] = normalized.split(".")
  const fractionCents = Number(`${fraction}00`.slice(0, 2))

  return Number(whole) * 100 + fractionCents
}

// `maxDecimals` is what the column that stores the value keeps, which can be fewer than the
// operations below take.
export function isQuantity(value: string, maxDecimals: number): boolean {
  const quantity = parseDecimal(value, { scale: maxDecimals })

  return quantity !== null && quantity.units > 0n
}

export function isPercentage(value: string, maxDecimals: number): boolean {
  const percentage = parseDecimal(value, { scale: maxDecimals })
  const hundred = 100n * powerOfTen(maxDecimals)

  return percentage !== null && percentage.units >= 0n && percentage.units <= hundred
}

// The `readTyped` functions read a value for a total shown while a form is filled in, long before
// the value is valid. What they return is always text the operations below accept: a value that
// cannot be read, a negative one included, reads as zero. Whether a value may be saved is for
// `isQuantity`, `isPercentage` and `isValidAmount` to say.
export function readTypedQuantity(value = ""): string {
  return readTypedDecimal(value, QUANTITY_DECIMALS)
}

export function readTypedPercentage(value = ""): string {
  const percentage = readTypedDecimal(value, PERCENTAGE_DECIMALS)

  return isPercentage(percentage, PERCENTAGE_DECIMALS) ? percentage : "100"
}

export function readTypedUnitPrice(value = ""): string {
  return parseAmountToCents(value) === null ? "0" : value.trim()
}

export function formatCentsForInput(cents: number | null, currency?: string): string {
  if (cents === null) return ""
  if (currency !== undefined) return toMajorUnits(cents, currency)

  const sign = cents < 0 ? "-" : ""
  const absolute = Math.abs(cents)
  const whole = Math.floor(absolute / 100)
  const fraction = absolute % 100

  return `${sign}${whole}.${String(fraction).padStart(2, "0")}`
}

// Written with the decimals the currency has, which is what `parseAmountToCents` reads back. An
// amount that needs more keeps them: 500.50 stored in JPY stays "500.50", which the parser refuses,
// because "501" in an input would save an amount nobody typed.
export function toMajorUnits(amount: number, currency: string): string {
  const stored = { units: toExactAmount(amount), scale: getAmountDigits(currency) }

  return toDecimalText(rescaleDecimal(stored, getCurrencyDigits(currency)) ?? stored)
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
// sign is the one `sort` expects.
export function compareAmounts(left: CurrencyAmount, right: CurrencyAmount): number {
  const leftUnits = toExactAmount(left.amount) * powerOfTen(getAmountDigits(right.currency))
  const rightUnits = toExactAmount(right.amount) * powerOfTen(getAmountDigits(left.currency))

  return Number(leftUnits - rightUnits)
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

// For an amount that is only shown. The refusal of one too large to hold would take down the whole
// page, report or API answer that shows it, so that amount reads as zero there. A write calls the
// operation itself, so that its action can answer the refusal with a message.
export function zeroIfTooLarge(calculate: () => number): number {
  try {
    return calculate()
  } catch (error) {
    if (!(error instanceof UnsafeAmountError)) throw error

    return 0
  }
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

// The text may have the decimals the currency has, and the amount must then fit the scale it is
// stored at. The two are separate refusals because the scale can be the smaller: 1.255 is a valid
// KWD amount that hundredths cannot hold.
function parseAmountInCurrency(value: string, currency: string): number | null {
  const typed = parseDecimal(value, { scale: getCurrencyDigits(currency) })

  if (!typed || value.startsWith("-")) return null

  const stored = rescaleDecimal(typed, getAmountDigits(currency))

  if (!stored) return null

  const amount = Number(stored.units)

  return Number.isSafeInteger(amount) ? amount : null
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
