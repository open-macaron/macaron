import type { ProviderId } from "@open-macaron/contracts";
import { generic } from "./generic/index.ts";
import { openrouter } from "./openrouter/index.ts";
import type { Provider } from "./provider.ts";

export * from "./provider.ts";
export { generic } from "./generic/index.ts";
export { openrouter } from "./openrouter/index.ts";

/** The providers this version supports, by id; an endpoint of any other is refused. */
export const PROVIDERS: ReadonlyMap<ProviderId, Provider> = new Map([
  [generic.id, generic],
  [openrouter.id, openrouter],
]);
