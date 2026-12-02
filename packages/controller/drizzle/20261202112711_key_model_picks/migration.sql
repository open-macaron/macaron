ALTER TABLE "llm_keys" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "fast_model_id" uuid;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "review_model_id" uuid;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD CONSTRAINT "llm_keys_model_fkey" FOREIGN KEY ("endpoint_id","model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD CONSTRAINT "llm_keys_fast_model_fkey" FOREIGN KEY ("endpoint_id","fast_model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD CONSTRAINT "llm_keys_review_model_fkey" FOREIGN KEY ("endpoint_id","review_model_id") REFERENCES "llm_endpoint_models"("endpoint_id","id") ON DELETE RESTRICT;--> statement-breakpoint
-- Picks were per user: each key gets its user's, where its endpoint offers that model at a price.
-- One it doesn't stays blank (the endpoint's default). users.model_preferences stays, unused.
UPDATE "llm_keys" k SET "model_id" = m."id"
FROM "users" u, "llm_endpoint_models" m
WHERE u."id" = k."user_id" AND m."endpoint_id" = k."endpoint_id" AND m."name" = u."model_preferences"->>'model' AND m."offered" AND m."price_id" IS NOT NULL;--> statement-breakpoint
UPDATE "llm_keys" k SET "fast_model_id" = m."id"
FROM "users" u, "llm_endpoint_models" m
WHERE u."id" = k."user_id" AND m."endpoint_id" = k."endpoint_id" AND m."name" = u."model_preferences"->>'fastModel' AND m."offered" AND m."price_id" IS NOT NULL;--> statement-breakpoint
UPDATE "llm_keys" k SET "review_model_id" = m."id"
FROM "users" u, "llm_endpoint_models" m
WHERE u."id" = k."user_id" AND m."endpoint_id" = k."endpoint_id" AND m."name" = u."model_preferences"->>'reviewModel' AND m."offered" AND m."price_id" IS NOT NULL;
