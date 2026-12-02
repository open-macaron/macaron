ALTER TABLE "llm_endpoints" DROP CONSTRAINT "llm_endpoints_base_url_key";--> statement-breakpoint
CREATE UNIQUE INDEX "llm_endpoints_provider_base_url" ON "llm_endpoints" ("provider","base_url");