CREATE TABLE "llm_key_targets" (
	"user_id" text,
	"target" text,
	"key_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_key_targets_pkey" PRIMARY KEY("user_id","target")
);
--> statement-breakpoint
ALTER TABLE "llm_key_events" ADD COLUMN "key_id" uuid;--> statement-breakpoint
ALTER TABLE "llm_key_events" ADD COLUMN "key_name" text;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "monthly_cap_micros" bigint;--> statement-breakpoint
ALTER TABLE "llm_keys" ADD COLUMN "monthly_token_cap" bigint DEFAULT 500000000;--> statement-breakpoint
-- Each user's one key becomes their default, named after its endpoint, with the user's caps.
-- users.monthly_cap_micros and monthly_token_cap stay, unused: a controller of the previous
-- release reads them until the rollout ends, or after a rollback. A later migration drops them.
UPDATE "llm_keys" SET
	"name" = left("llm_endpoints"."name", 40),
	"is_default" = true,
	"monthly_cap_micros" = "users"."monthly_cap_micros",
	"monthly_token_cap" = "users"."monthly_token_cap"
FROM "llm_endpoints", "users"
WHERE "llm_endpoints"."id" = "llm_keys"."endpoint_id" AND "users"."id" = "llm_keys"."user_id";--> statement-breakpoint
ALTER TABLE "llm_keys" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "llm_key_id" uuid;--> statement-breakpoint
-- Every run so far was billed to its payer's one key: this month's spend stays counted against its caps.
UPDATE "runs" SET "llm_key_id" = "llm_keys"."id" FROM "llm_keys" WHERE "llm_keys"."user_id" = "runs"."payer_id";--> statement-breakpoint
ALTER TABLE "llm_keys" DROP CONSTRAINT "llm_keys_pkey";--> statement-breakpoint
ALTER TABLE "llm_keys" ADD PRIMARY KEY ("id");--> statement-breakpoint
CREATE INDEX "llm_key_targets_key" ON "llm_key_targets" ("key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_keys_user_name" ON "llm_keys" ("user_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_keys_user_default" ON "llm_keys" ("user_id") WHERE "is_default";--> statement-breakpoint
CREATE INDEX "runs_llm_key_created" ON "runs" ("llm_key_id","created_at");--> statement-breakpoint
ALTER TABLE "llm_key_targets" ADD CONSTRAINT "llm_key_targets_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "llm_key_targets" ADD CONSTRAINT "llm_key_targets_key_id_llm_keys_id_fkey" FOREIGN KEY ("key_id") REFERENCES "llm_keys"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_llm_key_id_llm_keys_id_fkey" FOREIGN KEY ("llm_key_id") REFERENCES "llm_keys"("id") ON DELETE SET NULL;
