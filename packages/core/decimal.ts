// The value is `units / 10^scale`. BigInt holds it because a float cannot: 0.29 × 50 is
// 14.499999999999998 as floats, one cent short once it is rounded.
export type Decimal = {
  units: bigint
  scale: number
}

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/

// Given a scale, the result is at that scale and `scale` is the most decimals the text may write.
// Trailing zeros count towards it: "1.500" typed as an amount of euros may mean one thousand five
// hundred, so it is refused instead of read as 1.50.
export function parseDecimal(value: string, options: { scale?: number } = {}): Decimal | null {
  if (!DECIMAL_PATTERN.test(value)) return null

  const [whole, fraction = ""] = value.split(".")
  const scale = options.scale ?? fraction.length

  if (fraction.length > scale) return null

  return { units: BigInt(`${whole}${fraction.padEnd(scale, "0")}`), scale }
}

export function multiplyDecimals(left: Decimal, right: Decimal): Decimal {
  return { units: left.units * right.units, scale: left.scale + right.scale }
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

// PostgreSQL pads a `numeric` to its column's scale: a 2 in a `numeric(20,6)` column is read back as
// "2.000000".
export function normalizeDecimal(value: string): string | null {
  const decimal = parseDecimal(value)

  if (!decimal) return null

  let { units, scale } = decimal

  while (scale > 0 && units % 10n === 0n) {
    units /= 10n
    scale -= 1
  }

  return toDecimalText({ units, scale })
}

function toDecimalText({ units, scale }: Decimal): string {
  const sign = units < 0n ? "-" : ""
  const digits = absolute(units)
    .toString()
    .padStart(scale + 1, "0")

  if (scale === 0) return `${sign}${digits}`

  return `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value
}
