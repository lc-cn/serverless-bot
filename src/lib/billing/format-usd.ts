/** 把 micro-USD 写成美元，不到 1 美分时多写两位 */
export function formatUsd(micros: number): string {
  const usd = micros / 1_000_000;
  return `$${usd.toFixed(usd >= 0.0001 && usd < 0.01 ? 4 : 2)}`;
}
