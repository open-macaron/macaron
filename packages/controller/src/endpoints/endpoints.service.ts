import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type CreateEndpoint, type Endpoint, GitHubLogin } from "@open-macaron/contracts";
import type { CatalogResult } from "@open-macaron/providers";
import { asc, eq } from "drizzle-orm";
import { FieldRefused } from "../common/errors.ts";
import { APP_ENV, type AppEnv } from "../config/env.ts";
import type { Db } from "../db/db.module.ts";
import { adminAudit, llmEndpoints, users } from "../db/schema.ts";
import type { Actor } from "../accounts/invitations.service.ts";
import { ModelCatalogService } from "../catalog/model-catalog.service.ts";
import { ProviderRegistry, unsupported } from "../catalog/provider-registry.ts";
import { publicHostRefusal, type Resolve } from "./public-address.ts";

/** How the controller resolves host names; a token so tests give their own answers. */
export const RESOLVE = Symbol("RESOLVE");

type EndpointRow = typeof llmEndpoints.$inferSelect;

function toEndpoint(row: EndpointRow, createdBy: string | null): Endpoint {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    pricingNote: row.pricingNote,
    createdBy: createdBy === null ? null : GitHubLogin.parse(createdBy),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The LLM endpoints users may send their key to. Admins approve them (and the deployment's
 * defaults are inserted at start); a base URL never changes. Every address its host resolves to
 * must be public, checked when approved: the egress NetworkPolicy and Bifrost refuse private
 * ones again when a key is used.
 */
@Injectable()
export class EndpointsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EndpointsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Db,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(RESOLVE) private readonly resolve: Resolve,
    private readonly catalog: ModelCatalogService,
    private readonly registry: ProviderRegistry,
  ) {}

  /** The deployment's defaults: inserted when their base URL is missing, never updated. */
  async onApplicationBootstrap(): Promise<void> {
    for (const endpoint of this.env.LLM_ENDPOINT_DEFAULTS) {
      const refusal = await publicHostRefusal(endpoint.baseUrl, this.resolve);
      if (refusal !== undefined) {
        this.logger.warn(`default endpoint ${endpoint.baseUrl} left out: ${refusal}`);
        continue;
      }
      const [inserted] = await this.db
        .insert(llmEndpoints)
        .values({ name: endpoint.name, baseUrl: endpoint.baseUrl, pricingNote: endpoint.pricingNote })
        .onConflictDoNothing({ target: [llmEndpoints.provider, llmEndpoints.baseUrl] })
        .returning({ id: llmEndpoints.id });
      if (inserted !== undefined) this.logger.log(`default endpoint ${endpoint.name} (${endpoint.baseUrl}) approved`);
    }
  }

  async list(): Promise<Endpoint[]> {
    const rows = await this.db
      .select({ endpoint: llmEndpoints, createdBy: users.githubLogin })
      .from(llmEndpoints)
      .leftJoin(users, eq(users.id, llmEndpoints.createdBy))
      .orderBy(asc(llmEndpoints.createdAt));
    return rows.map(({ endpoint, createdBy }) => toEndpoint(endpoint, createdBy));
  }

  /** The endpoints users may pick now. */
  async enabled(): Promise<Endpoint[]> {
    return (await this.list()).filter((endpoint) => endpoint.enabled);
  }

  /**
   * Approves an endpoint with its catalog, in one transaction: a generic endpoint comes with the
   * pricing document an administrator uploads, a provider's own (OpenRouter) with its published
   * catalog, whose models an administrator then offers. Both are read before anything is stored.
   */
  async approve(input: CreateEndpoint, by: Actor): Promise<Endpoint> {
    const provider = this.registry.provider(input.provider);
    if (provider === undefined) throw new FieldRefused("provider", `This endpoint can't be approved: ${unsupported(input.provider)}.`);
    const baseUrl = input.provider === "generic" ? input.baseUrl : provider.fixedBaseUrl;
    if (baseUrl === undefined) throw new Error(`provider ${input.provider} has no base URL of its own`);
    const refusal = await publicHostRefusal(baseUrl, this.resolve);
    if (refusal !== undefined) throw new FieldRefused("baseUrl", `Keys can't be sent there: ${refusal}.`);
    const catalog: { readonly result: CatalogResult; readonly source: "upload" | "feed" } =
      input.provider === "generic" ? { result: this.catalog.parseUpload(input.provider, input.pricing), source: "upload" } : { result: await this.catalog.fetchFeed({ provider: input.provider, baseUrl }), source: "feed" };
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(llmEndpoints)
        .values({ name: input.name, provider: input.provider, baseUrl, pricingNote: input.pricingNote, createdBy: by.id })
        .onConflictDoNothing({ target: [llmEndpoints.provider, llmEndpoints.baseUrl] })
        .returning();
      if (row === undefined) throw new FieldRefused(input.provider === "generic" ? "baseUrl" : "provider", "This endpoint is approved already: enable it rather than adding it again.");
      await tx.insert(adminAudit).values({ actorId: by.id, action: "endpoint.approve", target: `endpoint:${row.id}`, details: { name: row.name, provider: row.provider, baseUrl: row.baseUrl } });
      await this.catalog.store(tx, row.id, catalog.result, { source: catalog.source, by });
      return toEndpoint(row, by.githubLogin);
    });
  }

  /** Enables or disables an endpoint; its base URL, like everything else about it, stays. */
  async setEnabled(id: string, enabled: boolean, by: Actor): Promise<Endpoint> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.update(llmEndpoints).set({ enabled }).where(eq(llmEndpoints.id, id)).returning();
      if (row === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
      await tx.insert(adminAudit).values({ actorId: by.id, action: enabled ? "endpoint.enable" : "endpoint.disable", target: `endpoint:${id}`, details: { name: row.name } });
      const [creator] = row.createdBy === null ? [] : await tx.select({ login: users.githubLogin }).from(users).where(eq(users.id, row.createdBy));
      return toEndpoint(row, creator?.login ?? null);
    });
  }
}
