/**
 * Voice only: rewrite tool results so the speech model says amounts the way a person would.
 * "₦1,000.50" -> "1000 naira 50 kobo", "$2.96" -> "2 dollars 96 cents", "2,041" -> "2041".
 * Without this, Sonic reads "1,000" as "one comma zero zero zero".
 */
export function speakable(value: unknown): unknown {
  if (typeof value === "string") return speakText(value);
  if (Array.isArray(value)) return value.map(speakable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, speakable(v)]));
  return value;
}

export function speakText(s: string): string {
  return s
    .replace(/(-?)₦\s?([\d,]+)(?:\.(\d{1,2}))?/g, (_m, neg: string, whole: string, frac?: string) => {
      const n = whole.replace(/,/g, "");
      const kobo = frac ? Number(frac.padEnd(2, "0")) : 0;
      return `${neg ? "minus " : ""}${n} naira${kobo ? ` ${kobo} kobo` : ""}`;
    })
    .replace(/\$\s?([\d,]+)(?:\.(\d{1,2}))?/g, (_m, whole: string, frac?: string) => {
      const cents = frac ? Number(frac.padEnd(2, "0")) : 0;
      return `${whole.replace(/,/g, "")} dollars${cents ? ` ${cents} cents` : ""}`;
    })
    .replace(/(\d),(?=\d{3}\b)/g, "$1");
}
