CREATE TABLE "database_backups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"database" text NOT NULL,
	"file" text NOT NULL,
	"bytes" bigint NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "database_backups_database_finished" ON "database_backups" ("database","finished_at");