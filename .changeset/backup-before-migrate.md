---
"@open-macaron/controller": minor
---

A controller release with migrations to apply starts only after a recent backup of the database, when `MIGRATION_BACKUP_MAX_AGE_MINUTES` is set: the backup job records each completed dump in the new `database_backups` table, and without one recent enough the new pod exits with the command to run while the previous one keeps serving. A fresh database, and a release without migrations, start as before.
