import type { ModelPrice, PricingDocument, ProviderId } from "@open-macaron/contracts";

/**
 * One GET, as the controller makes it for a provider: to public addresses only, no redirect,
 * bounded in time and size. A provider never opens a connection of its own. `maxBytes` raises the
 * size bound for a large answer (a catalog), up to the controller's own ceiling.
 */
export type HttpGet = (url: string, headers: Readonly<Record<string, string>>, options?: { readonly maxBytes?: number }) => Promise<{ readonly status: number; readonly body: string }>;

/** Why a GET didn't get an answer, in words for an administrator or a user. */
export class FetchFailed extends Error {
  override readonly name = "FetchFailed";

  constructor(readonly reason: string) {
    super(reason);
  }
}

/** What a provider is given: the endpoint's base URL, and the controller's safe GET. */
export interface ProviderContext {
  readonly baseUrl: string;
  readonly http: HttpGet;
}

/** What an endpoint said of a key, with nothing of the key or the endpoint's answer in it. */
export type KeyCheck =
  /** `models`: what the key may use, when the endpoint lists models per key. */
  | { readonly outcome: "accepted"; readonly models?: readonly string[] }
  | { readonly outcome: "rejected"; readonly status: number }
  | { readonly outcome: "unreachable"; readonly reason: string };

/** How the gateway (Bifrost) reaches the endpoint. */
export interface Gateway {
  /** Bifrost's base provider type for the endpoint's runtime provider. */
  readonly providerType: "anthropic";
  /** Whether runs may send a model name other than the endpoint's own (the key aliases it). */
  readonly aliases: boolean;
}

/** One model as a provider describes it; the controller decides whether and how to store it. */
export interface CatalogModel {
  readonly name: string;
  readonly upstreamId: string;
  readonly label?: string;
  readonly readsImages: boolean;
  /** Its price, or why it has none usable: runs refuse an unpriced model. */
  readonly price: ModelPrice | { readonly unpriced: string };
}

export interface CatalogResult {
  readonly models: readonly CatalogModel[];
}

/** Where an endpoint's catalog comes from. */
export type CatalogSource =
  | {
      /** An administrator uploads a pricing document. */
      readonly kind: "upload";
      parse(document: PricingDocument): CatalogResult;
    }
  | {
      /** The provider publishes its models and prices; the controller refreshes them. */
      readonly kind: "feed";
      fetch(context: ProviderContext): Promise<CatalogResult>;
    };

/** Everything that differs between kinds of endpoint. Nothing outside a provider tests its id. */
export interface Provider {
  readonly id: ProviderId;
  /** Its one official base URL, when it has one: administrators then type none. */
  readonly fixedBaseUrl?: string;
  readonly gateway: Gateway;
  /** Checks a key with the endpoint, through `context.http`. */
  checkKey(context: ProviderContext, key: string): Promise<KeyCheck>;
  readonly catalog: CatalogSource;
}
