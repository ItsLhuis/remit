// The value is `units / 10^scale`. BigInt holds it because a float cannot: 0.29 × 50 is
// 14.499999999999998 as floats, one cent short once it is rounded.
export type Decimal = {
  units: bigint
  scale: number
}

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/

export function isDecimalText(value: string): value is `${number}` {
  return DECIMAL_PATTERN.test(value)
}

// Given a scale, the result is at that scale and `scale` is the most decimals the text may write.
// Trailing zeros count towards it: "1.500" typed as an amount of euros may mean one thousand five
// hundred, so it is refused instead of read as 1.50. `wholeDigits` is the most digits it may have
// before the point, leading zeros aside. Both limits are checked on the length of the text, because
// a BigInt of the hundreds of thousands of digits a request can carry is slow to make.
export function parseDecimal(
  value: string,
  { scale: maxDecimals, wholeDigits }: { scale?: number; wholeDigits?: number } = {}
): Decimal | null {
  if (!isDecimalText(value)) return null

  const [whole, fraction = ""] = value.split(".")
  const scale = maxDecimals ?? fraction.length

  if (fraction.length > scale) return null
  if (wholeDigits !== undefined && whole.replace(/^-?0*/, "").length > wholeDigits) return null

  return { units: BigInt(`${whole}${fraction.padEnd(scale, "0")}`), scale }
}

export function addDecimals(left: Decimal, right: Decimal): Decimal {
  const scale = Math.max(left.scale, right.scale)
  const leftUnits = left.units * powerOfTen(scale - left.scale)
  const rightUnits = right.units * powerOfTen(scale - right.scale)

  return { units: leftUnits + rightUnits, scale }
}

export function multiplyDecimals(left: Decimal, right: Decimal): Decimal {
  return { units: left.units * right.units, scale: left.scale + right.scale }
}

// Null when the new scale cannot hold the value exactly, so that rounding stays a decision of the
// caller.
export function rescaleDecimal({ units, scale }: Decimal, newScale: number): Decimal | null {
  if (newScale >= scale) return { units: units * powerOfTen(newScale - scale), scale: newScale }

  const divisor = powerOfTen(scale - newScale)

  if (units % divisor !== 0n) return null

  return { units: units / divisor, scale: newScale }
}

type RoundingMode = "halfAwayFromZero" | "halfEven"

// BigInt division truncates towards zero, so the remainder decides whether the quotient moves one
// step further from zero.
export function roundQuotient(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = "halfAwayFromZero"
): bigint {
  const quotient = numerator / denominator
  const twiceRemainder = absolute(numerator % denominator) * 2n
  const divisor = absolute(denominator)

  const isHalf = twiceRemainder === divisor
  const staysOnHalf = mode === "halfEven" && quotient % 2n === 0n

  if (twiceRemainder < divisor || (isHalf && staysOnHalf)) return quotient

  return numerator < 0n === denominator < 0n ? quotient + 1n : quotient - 1n
}

// PostgreSQL pads a `numeric` to its column's scale: a 2 in a `numeric(20,6)` column is read back
// as "2.000000". Null stays null, for a column that may hold none.
export function normalizeDecimal(value: string | null): string | null {
  const decimal = value === null ? null : parseDecimal(value)

  if (!decimal) return null

  let { units, scale } = decimal

  while (scale > 0 && units % 10n === 0n) {
    units /= 10n
    scale -= 1
  }

  return toDecimalText({ units, scale })
}

// For text already known to be a decimal, such as a validated field or a `numeric` column that
// cannot be null. Anything else is returned as it is.
export function toPlainDecimal(value: string): string {
  return normalizeDecimal(value) ?? value
}

export function toDecimalText({ units, scale }: Decimal): string {
  const sign = units < 0n ? "-" : ""
  const digits = absolute(units)
    .toString()
    .padStart(scale + 1, "0")

  if (scale === 0) return `${sign}${digits}`

  return `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}

export function powerOfTen(exponent: number): bigint {
  return 10n ** BigInt(exponent)
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value
}
