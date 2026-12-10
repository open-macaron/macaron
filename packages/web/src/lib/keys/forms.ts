import type { Mode } from "@open-macaron/contracts/mode";
import { z } from "zod";

// The key form's input, shared by its remote function (server validation) and the form
// (preflight, in the browser). The controller checks it again.

// Records are the controller's API types, from its generated client. Type-only: erased from the
// browser bundle, so nothing of the server-only client reaches it.
import type { GetMyLlmKeyEventsResponse, GetMyLlmKeysResponse } from "#lib/server/controller/generated/types.gen.js";

export type MyLlmKeys = GetMyLlmKeysResponse;
export type LlmKey = MyLlmKeys["keys"][number];
export type EndpointChoice = MyLlmKeys["endpoints"][number];
export type KeyMonth = LlmKey["month"];
export type OfferedModel = EndpointChoice["models"][number];
export type LlmKeyEvent = GetMyLlmKeyEventsResponse["events"][number];

/** The history's page size: the same arguments on both sides, so a change refreshes the page shown. */
export const HISTORY_PAGE = 25;

const KeyValue = z
  .string()
  .trim()
  .min(8, "Paste the whole key: this is too short.")
  .max(1024, "This is too long for an API key.")
  .regex(/^[\x21-\x7e]+$/, "An API key has no spaces or special characters: check what you pasted.");

/** As the controller's LlmKeyName: refusals quote it on GitHub. */
export const KeyNameField = z
  .string()
  .trim()
  .min(1, "Name the key, like Work or Personal.")
  .max(40, "Keep the name under 40 characters.")
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, "Letters, digits, spaces, dots, dashes and underscores only.");

/**
 * `_key` starts with an underscore: SvelteKit never sends such a field back to the browser, not
 * even to refill the form after a refusal.
 */
export const AddKeyInput = z.object({ name: KeyNameField, endpointId: z.uuid("Choose an endpoint."), _key: KeyValue });

/** A new secret for the saved key `keyId`, on its endpoint. */
export const ReplaceKeyInput = z.object({ keyId: z.uuid(), _key: KeyValue });

/** An organisation (`owner`) or a repository (`owner/name`), as the controller's KeyTarget. */
export const TargetInput = z.object({
  target: z
    .string()
    .trim()
    .regex(/^(?!-)[A-Za-z0-9-]{1,39}(?<!-)(\/[A-Za-z0-9._-]{1,100})?$/, "Enter an organisation (podman-desktop) or a repository (podman-desktop/extension-bootc)."),
  keyId: z.uuid("Choose one of your keys."),
});

/** An empty field clears the key's cap. */
export const CapInput = z.object({
  keyId: z.uuid(),
  monthlyCapUsd: z
    .number("Enter an amount in dollars, like 50.")
    .positive("A cap is above $0: clear the field for no cap.")
    .max(100_000, "Keep the cap under $100,000.")
    .multipleOf(0.01, "Use whole cents.")
    .optional()
    .transform((cap) => cap ?? null),
});

/** In millions of tokens, as the key page asks for it; an empty field clears the key's cap. */
export const TokenCapInput = z.object({
  keyId: z.uuid(),
  monthlyTokenCapMillions: z
    .number("Enter millions of tokens, like 500.")
    .int("Use whole millions of tokens.")
    .positive("A cap is above 0 tokens: clear the field for no cap.")
    .max(100_000, "Keep the cap under 100,000 million tokens.")
    .optional()
    .transform((cap) => cap ?? null),
});

/** A model pick: blank keeps the endpoint's default (null). */
const Pick = z
  .union([z.uuid(), z.literal("")])
  .optional()
  .transform((id) => (id === undefined || id === "" ? null : id));

/** A model per mode: blank runs the mode on the key's model. Exhaustive: a new mode doesn't compile without its field. */
const modePicks: Readonly<Record<Mode, typeof Pick>> = {
  triage: Pick,
  plan: Pick,
  implement: Pick,
  address_review: Pick,
  reproduce: Pick,
  verify: Pick,
  retro: Pick,
  review: Pick,
  full_review: Pick,
};

/** A key's models, among its endpoint's offered ones. */
export const PicksInput = z.object({ keyId: z.uuid(), modelId: Pick, fastModelId: Pick, modes: z.object(modePicks) });
