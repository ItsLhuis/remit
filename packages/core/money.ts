import { type Decimal, multiplyDecimals, parseDecimal, roundQuotient } from "./decimal"

const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/

// The most decimals each value may have. A longer one is refused, because rounding it here would
// price a value nobody wrote.
const QUANTITY_DECIMALS = 6
const UNIT_PRICE_DECIMALS = 10
const PERCENTAGE_DECIMALS = 6

export function isValidAmount(value: string): boolean {
  const normalized = value.trim()

  return normalized === "" || AMOUNT_PATTERN.test(normalized)
}

// Parses digit-by-digit rather than multiplying the parsed float by 100: `Number("8.20") * 100`
// is 819.9999999999999, so the obvious one-liner silently loses a cent on some inputs. The
// right-padded slice turns "2" into 20 cents and "20" into 20 cents, which the pattern's 1-2
// fraction digits are the only cases to cover.
export function parseAmountToCents(value: string): number | null {
  const normalized = value.trim()

  if (!AMOUNT_PATTERN.test(normalized)) return null

  const [whole, fraction = ""] = normalized.split(".")
  const fractionCents = Number(`${fraction}00`.slice(0, 2))

  return Number(whole) * 100 + fractionCents
}

export function formatCentsForInput(cents: number | null): string {
  if (cents === null) return ""

  const sign = cents < 0 ? "-" : ""
  const absolute = Math.abs(cents)
  const whole = Math.floor(absolute / 100)
  const fraction = absolute % 100

  return `${sign}${whole}.${String(fraction).padStart(2, "0")}`
}

// Throws rather than returning the nearest number: past 2^53 a `number` skips integers, so the
// amount would change without a trace. It takes text because that is how the driver returns a
// `bigint` column and an SQL sum.
export function toSafeAmount(value: bigint | number | string): number {
  const amount = Number(
    typeof value === "string" ? parseDecimal(value, { scale: 0 })?.units : value
  )

  if (!Number.isSafeInteger(amount)) {
    throw new Error(`Amount is not a safe integer: "${value}"`)
  }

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

function powerOfTen(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}
