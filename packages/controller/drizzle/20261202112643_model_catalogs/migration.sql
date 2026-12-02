CREATE TYPE "endpoint_provider" AS ENUM('generic', 'openrouter');--> statement-breakpoint
CREATE TYPE "llm_price_source" AS ENUM('seed', 'upload', 'feed');--> statement-breakpoint
CREATE TYPE "run_model_role" AS ENUM('model', 'fast', 'review');--> statement-breakpoint
CREATE TABLE "llm_endpoint_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"endpoint_id" uuid NOT NULL,
	"name" text NOT NULL,
	"upstream_id" text NOT NULL,
	"label" text,
	"reads_images" boolean NOT NULL,
	"offered" boolean DEFAULT false NOT NULL,
	"price_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_model_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"model_id" uuid NOT NULL,
	"source" "llm_price_source" NOT NULL,
	"set_by" text,
	"free" boolean NOT NULL,
	"max_run_tokens" bigint,
	"patch" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_model_prices_free_or_priced" CHECK (("free" AND "max_run_tokens" IS NOT NULL AND "max_run_tokens" > 0 AND "patch" IS NULL) OR (NOT "free" AND "patch" IS NOT NULL AND "max_run_tokens" IS NULL)),
	CONSTRAINT "llm_model_prices_feed_never_free" CHECK (NOT "free" OR "source" <> 'feed')
);
--> statement-breakpoint
CREATE TABLE "run_models" (
	"run_id" uuid,
	"role" "run_model_role",
	"model_id" uuid NOT NULL,
	"price_id" uuid NOT NULL,
	CONSTRAINT "run_models_pkey" PRIMARY KEY("run_id","role")
);
--> statement-breakpoint
ALTER TABLE "llm_endpoints" ADD COLUMN "provider" "endpoint_provider" DEFAULT 'generic'::"endpoint_provider" NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_endpoints" ADD COLUMN "default_model_id" uuid;--> statement-breakpoint
ALTER TABLE "llm_endpoints" ADD COLUMN "default_fast_model_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_endpoint_models_endpoint_name" ON "llm_endpoint_models" ("endpoint_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_endpoint_models_endpoint_id" ON "llm_endpoint_models" ("endpoint_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_model_prices_model_id" ON "llm_model_prices" ("model_id","id");--> statement-breakpoint
CREATE INDEX "llm_model_prices_model_at" ON "llm_model_prices" ("model_id","created_at");--> statement-breakpoint
CREATE INDEX "run_models_model" ON "run_models" ("model_id");--> statement-breakpoint
ALTER TABLE "llm_endpoint_models" ADD CONSTRAINT "llm_endpoint_models_endpoint_id_llm_endpoints_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "llm_endpoints"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_endpoint_models" ADD CONSTRAINT "llm_endpoint_models_price_fkey" FOREIGN KEY ("id","price_id") REFERENCES "llm_model_prices"("model_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_endpoints" ADD CONSTRAINT "llm_endpoints_default_model_fkey" FOREIGN KEY ("id","default_model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_endpoints" ADD CONSTRAINT "llm_endpoints_default_fast_model_fkey" FOREIGN KEY ("id","default_fast_model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_model_prices" ADD CONSTRAINT "llm_model_prices_model_id_llm_endpoint_models_id_fkey" FOREIGN KEY ("model_id") REFERENCES "llm_endpoint_models"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_model_prices" ADD CONSTRAINT "llm_model_prices_set_by_users_id_fkey" FOREIGN KEY ("set_by") REFERENCES "users"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "run_models" ADD CONSTRAINT "run_models_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "run_models" ADD CONSTRAINT "run_models_price_fkey" FOREIGN KEY ("model_id","price_id") REFERENCES "llm_model_prices"("model_id","id") ON DELETE RESTRICT;--> statement-breakpoint
-- Every endpoint so far was priced from deploy/bifrost/pricing.json, the same list for all: each
-- gets it as its catalog (literal values, filtered to Bifrost's price fields as PriceList did),
-- offered, with the configuration's models as defaults. Behaviour is unchanged.
INSERT INTO "llm_endpoint_models" ("endpoint_id", "name", "upstream_id", "reads_images", "offered")
SELECT e."id", m."name", m."name", m."reads_images", true
FROM "llm_endpoints" e CROSS JOIN (VALUES
  ('claude-haiku-5-5', true),
  ('claude-opus-5-5', true),
  ('claude-sonnet-5-5', true),
  ('rits/deepseek-ai/DeepSeek-V4.1-Flash-1017', false)
) AS m("name", "reads_images");--> statement-breakpoint
INSERT INTO "llm_model_prices" ("model_id", "source", "free", "max_run_tokens", "patch")
SELECT m."id", 'seed', p."free", p."max_run_tokens", p."patch"
FROM "llm_endpoint_models" m JOIN (VALUES
  ('claude-haiku-5-5', false, NULL, '{"cache_creation_input_token_cost":1.25e-07,"cache_creation_input_token_cost_above_100k_tokens":6.25e-07,"cache_creation_input_token_cost_above_1hr":2e-07,"cache_creation_input_token_cost_above_1hr_above_100k_tokens":1e-06,"cache_read_input_token_cost":1e-08,"cache_read_input_token_cost_above_100k_tokens":5e-08,"input_cost_per_token":1e-07,"input_cost_per_token_above_100k_tokens":5e-07,"input_cost_per_token_batches":5e-08,"output_cost_per_token":5e-07,"output_cost_per_token_above_100k_tokens":2.5e-06,"output_cost_per_token_batches":2.5e-07,"web_search_cost_per_request":0.01}'::jsonb),
  ('claude-opus-5-5', false, NULL, '{"cache_creation_input_token_cost":5e-06,"cache_creation_input_token_cost_above_1hr":8e-06,"cache_read_input_token_cost":2e-07,"inference_geo_us_multiplier":1.1,"input_cost_per_token":4e-06,"input_cost_per_token_batches":2e-06,"input_cost_per_token_fast":8e-06,"output_cost_per_token":2e-05,"output_cost_per_token_batches":1e-05,"output_cost_per_token_fast":4e-05,"web_search_cost_per_request":0.01}'::jsonb),
  ('claude-sonnet-5-5', false, NULL, '{"cache_creation_input_token_cost":2.5e-06,"cache_creation_input_token_cost_above_1hr":4e-06,"cache_read_input_token_cost":1e-07,"input_cost_per_token":2e-06,"input_cost_per_token_batches":1e-06,"output_cost_per_token":1e-05,"output_cost_per_token_batches":5e-06,"web_search_cost_per_request":0.01}'::jsonb),
  ('rits/deepseek-ai/DeepSeek-V4.1-Flash-1017', true, 50000000, NULL)
) AS p("name", "free", "max_run_tokens", "patch") ON p."name" = m."name";--> statement-breakpoint
UPDATE "llm_endpoint_models" m SET "price_id" = p."id" FROM "llm_model_prices" p WHERE p."model_id" = m."id";--> statement-breakpoint
UPDATE "llm_endpoints" e SET
  "default_model_id" = (SELECT m."id" FROM "llm_endpoint_models" m WHERE m."endpoint_id" = e."id" AND m."name" = 'claude-sonnet-5-5'),
  "default_fast_model_id" = (SELECT m."id" FROM "llm_endpoint_models" m WHERE m."endpoint_id" = e."id" AND m."name" = 'claude-haiku-5-5');
