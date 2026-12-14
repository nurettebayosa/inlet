/** Stellar assets use 7 decimal places: 1 unit = 10_000_000 stroops. */
export const DECIMALS = 7;
const SCALE = 10n ** BigInt(DECIMALS);

/** "12.5" -> 125000000n. Rejects more than 7 decimals rather than rounding money. */
export function toStroops(amount: string): bigint {
  const s = amount.trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`Not an amount: "${amount}"`);
  const frac = m[2] ?? "";
  if (frac.length > DECIMALS) throw new Error(`At most ${DECIMALS} decimal places: "${amount}"`);
  return BigInt(m[1]) * SCALE + BigInt(frac.padEnd(DECIMALS, "0") || "0");
}

/** 125000000n -> "12.5". Keeps at least `minDecimals` places, e.g. 2 for "12.50". */
export function fromStroops(stroops: bigint, minDecimals = 0): string {
  const neg = stroops < 0n;
  const abs = neg ? -stroops : stroops;
  const whole = abs / SCALE;
  let frac = (abs % SCALE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  if (frac.length < minDecimals) frac = frac.padEnd(minDecimals, "0");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}
