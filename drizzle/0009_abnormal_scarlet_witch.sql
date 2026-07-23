PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text,
	`provider` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	`entity_id` text NOT NULL,
	`status` text DEFAULT 'received' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`result_json` text,
	`result_expires_at` integer,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`processed_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "webhook_events_provider_check" CHECK("__new_webhook_events"."provider" in ('meta', 'baileys', 'asaas')),
	CONSTRAINT "webhook_events_status_check" CHECK("__new_webhook_events"."status" in ('received', 'queued', 'processing', 'processed', 'failed')),
	CONSTRAINT "webhook_events_attempts_check" CHECK("__new_webhook_events"."attempts" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_webhook_events`("id", "workspace_id", "provider", "event_id", "kind", "entity_id", "status", "attempts", "error_code", "result_json", "result_expires_at", "received_at", "processed_at", "updated_at") SELECT "id", "workspace_id", "provider", "event_id", "kind", "entity_id", "status", "attempts", "error_code", "result_json", "result_expires_at", "received_at", "processed_at", "updated_at" FROM `webhook_events`;--> statement-breakpoint
DROP TABLE `webhook_events`;--> statement-breakpoint
ALTER TABLE `__new_webhook_events` RENAME TO `webhook_events`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_provider_event_unique` ON `webhook_events` (`provider`,`event_id`);--> statement-breakpoint
CREATE INDEX `webhook_events_status_received_idx` ON `webhook_events` (`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `webhook_events_workspace_idx` ON `webhook_events` (`workspace_id`);