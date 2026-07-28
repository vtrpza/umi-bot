PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_lead_records` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`stage` text DEFAULT 'new' NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`summary` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`,`conversation_id`) REFERENCES `conversations`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "lead_records_stage_check" CHECK("__new_lead_records"."stage" in ('new', 'collecting', 'qualified', 'handoff', 'ready'))
);
--> statement-breakpoint
INSERT INTO `__new_lead_records`("id", "workspace_id", "conversation_id", "stage", "answers", "summary", "created_at", "updated_at") SELECT "id", "workspace_id", "conversation_id", "stage", "answers", "summary", "created_at", "updated_at" FROM `lead_records`;--> statement-breakpoint
DROP TABLE `lead_records`;--> statement-breakpoint
ALTER TABLE `__new_lead_records` RENAME TO `lead_records`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `lead_records_workspace_conversation_unique` ON `lead_records` (`workspace_id`,`conversation_id`);