import type { Endpoint } from "#lib/admin/forms.js";

/** How the admin pages name each provider. */
export const providerLabel: Readonly<Record<Endpoint["provider"], string>> = {
  generic: "Generic",
  openrouter: "OpenRouter",
};
