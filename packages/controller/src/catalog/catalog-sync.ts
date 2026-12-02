import { Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { eq } from "drizzle-orm";
import { describeError } from "../common/errors.ts";
import type { Db } from "../db/db.module.ts";
import { llmEndpoints } from "../db/schema.ts";
import { Jobs, NoPayload, Queue } from "../jobs/jobs.ts";
import { ModelCatalogService } from "./model-catalog.service.ts";
import { ProviderRegistry } from "./provider-registry.ts";

/**
 * Refreshes, once a day, the catalogs of enabled endpoints whose provider publishes one. An endpoint
 * whose feed fails keeps its prices until the next sync; the others are synced regardless.
 */
@Injectable()
export class CatalogSync implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatalogSync.name);

  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly jobs: Jobs,
    private readonly registry: ProviderRegistry,
    private readonly catalog: ModelCatalogService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.work(Queue.syncCatalogs, NoPayload, () => this.syncAll());
  }

  async syncAll(): Promise<void> {
    const endpoints = await this.db.select({ id: llmEndpoints.id, name: llmEndpoints.name, provider: llmEndpoints.provider }).from(llmEndpoints).where(eq(llmEndpoints.enabled, true));
    for (const endpoint of endpoints) {
      if (this.registry.provider(endpoint.provider)?.catalog.kind !== "feed") continue;
      try {
        const report = await this.catalog.sync(endpoint.id, undefined);
        this.logger.log(`${endpoint.name}: ${String(report.added.length)} models added, ${String(report.repriced.length)} repriced, ${String(report.unpriced.length)} unpriced`);
      } catch (error) {
        this.logger.error(`${endpoint.name}: catalog not synced: ${describeError(error)}`);
      }
    }
  }
}
