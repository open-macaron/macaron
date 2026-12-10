CREATE TABLE "llm_key_mode_models" (
	"key_id" uuid,
	"endpoint_id" uuid NOT NULL,
	"mode" "run_mode",
	"model_id" uuid NOT NULL,
	CONSTRAINT "llm_key_mode_models_pkey" PRIMARY KEY("key_id","mode")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "llm_keys_id_endpoint" ON "llm_keys" ("id","endpoint_id");--> statement-breakpoint
ALTER TABLE "llm_key_mode_models" ADD CONSTRAINT "llm_key_mode_models_key_fkey" FOREIGN KEY ("key_id","endpoint_id") REFERENCES "llm_keys"("id","endpoint_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "llm_key_mode_models" ADD CONSTRAINT "llm_key_mode_models_model_fkey" FOREIGN KEY ("endpoint_id","model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
-- A key's review model becomes its `review` pick, which also checks a full review's rules.
-- llm_keys.review_model_id stays, unused: the previous release reads it until this one serves.
INSERT INTO "llm_key_mode_models" ("key_id", "endpoint_id", "mode", "model_id")
SELECT "id", "endpoint_id", 'review', "review_model_id" FROM "llm_keys" WHERE "review_model_id" IS NOT NULL;
