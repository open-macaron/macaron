import type { z } from "zod";
import { zUploadEndpointPricingBody } from "#lib/server/controller/generated/zod.gen.js";

type PricingDocument = z.infer<typeof zUploadEndpointPricingBody>["pricing"];

/**
 * A pricing file's document, or what's wrong with it in words for the form. Server-only: the
 * schema is the controller's own, from its generated client.
 */
export async function readPricing(file: File): Promise<{ readonly pricing: PricingDocument } | { readonly problem: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return { problem: "This file isn't JSON: export the endpoint's pricing.json again." };
  }
  const checked = zUploadEndpointPricingBody.shape.pricing.safeParse(parsed);
  if (checked.success) return { pricing: checked.data };
  const [first] = checked.error.issues;
  const where = first === undefined || first.path.length === 0 ? "" : ` (at ${first.path.map(String).join(".")})`;
  return { problem: `This isn't a pricing document${where}: ${first?.message ?? "unexpected content"}. Each model needs its prices per token, or "free": true with "max_run_tokens".` };
}
