import { Inject, Injectable } from "@nestjs/common";
import type { ProviderId } from "@open-macaron/contracts";
import { type CatalogResult, FetchFailed, type Gateway, type HttpGet, type KeyCheck, type Provider } from "@open-macaron/providers";
import { AnswerTooLarge, NotPublicAddress, ProbeTimeout, publicHttpsGet } from "../keys/key-check.ts";

/** The providers this controller supports, by id (`PROVIDERS` of packages/providers). */
export const PROVIDER_LIST = Symbol("PROVIDER_LIST");
/** The GET providers make: `providerHttp`, or a fake in tests. */
export const PROVIDER_HTTP = Symbol("PROVIDER_HTTP");

/** publicHttpsGet, with its failures in words a provider can pass on to an administrator or a user. */
export const providerHttp: HttpGet = async (url, headers, options) => {
  try {
    return await publicHttpsGet(url, headers, options);
  } catch (error) {
    if (error instanceof ProbeTimeout) throw new FetchFailed("no answer within 10 seconds");
    if (error instanceof AnswerTooLarge) throw new FetchFailed("its answer is larger than expected");
    if (error instanceof NotPublicAddress) throw new FetchFailed("its host now resolves to a private or reserved address");
    throw new FetchFailed("the endpoint couldn't be reached");
  }
};

/** An endpoint as the registry needs it. */
export interface EndpointRef {
  readonly provider: ProviderId;
  readonly baseUrl: string;
}

/** Why an endpoint can't be used by this version: its provider came with a later one. */
export const unsupported = (provider: ProviderId): string => `its provider (${provider}) isn't supported by this version of macaron`;

/**
 * The only place that maps an endpoint to its provider. Providers get the controller's safe GET
 * (public addresses, no redirect, bounded) and nothing else.
 */
@Injectable()
export class ProviderRegistry {
  constructor(
    @Inject(PROVIDER_LIST) private readonly providers: ReadonlyMap<ProviderId, Provider>,
    @Inject(PROVIDER_HTTP) private readonly http: HttpGet,
  ) {}

  /** The endpoint's provider; undefined when this version doesn't support it. */
  provider(id: ProviderId): Provider | undefined {
    return this.providers.get(id);
  }

  /** How the gateway reaches the endpoint; undefined when its provider isn't supported. */
  gateway(id: ProviderId): Gateway | undefined {
    return this.providers.get(id)?.gateway;
  }

  /** Checks a key with its endpoint, as the endpoint's provider does. */
  async checkKey(endpoint: EndpointRef, key: string): Promise<KeyCheck> {
    const provider = this.providers.get(endpoint.provider);
    if (provider === undefined) return { outcome: "unreachable", reason: unsupported(endpoint.provider) };
    return provider.checkKey({ baseUrl: endpoint.baseUrl, http: this.http }, key);
  }

  /** The catalog the endpoint's provider publishes; undefined when its models come from uploads. Throws FetchFailed. */
  async fetchCatalog(endpoint: EndpointRef): Promise<CatalogResult | undefined> {
    const source = this.providers.get(endpoint.provider)?.catalog;
    if (source?.kind !== "feed") return undefined;
    return source.fetch({ baseUrl: endpoint.baseUrl, http: this.http });
  }
}
