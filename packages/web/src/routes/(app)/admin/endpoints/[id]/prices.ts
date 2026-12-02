import type { EndpointModel } from "#lib/admin/forms.js";

const perMillion = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** A per-token price as admins read price lists: dollars per million tokens; blank when unset. */
export function perMTok(price: EndpointModel["price"], field: string): string {
  if (price === null || price.free) return "";
  const perToken = price.patch[field];
  return perToken === undefined ? "" : perMillion.format(perToken * 1_000_000);
}
