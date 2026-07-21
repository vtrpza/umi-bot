CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`id_token` text,
	`password` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_provider_account_unique` ON `account` (`provider_id`,`account_id`);--> statement-breakpoint
CREATE INDEX `account_user_id_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`actor_user_id` text,
	`kind` text NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `audit_events_workspace_created_idx` ON `audit_events` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `billing_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`asaas_customer_id` text,
	`asaas_subscription_id` text,
	`plan_code` text NOT NULL,
	`billing_cycle` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`current_period_end` integer,
	`grace_ends_at` integer,
	`canceled_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "billing_accounts_plan_code_check" CHECK("billing_accounts"."plan_code" in ('essential', 'pro', 'scale')),
	CONSTRAINT "billing_accounts_cycle_check" CHECK("billing_accounts"."billing_cycle" in ('monthly', 'annual')),
	CONSTRAINT "billing_accounts_status_check" CHECK("billing_accounts"."status" in ('pending', 'active', 'past_due', 'suspended', 'canceled', 'refunded', 'chargeback'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_accounts_workspace_id_unique` ON `billing_accounts` (`workspace_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_accounts_asaas_customer_id_unique` ON `billing_accounts` (`asaas_customer_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_accounts_asaas_subscription_id_unique` ON `billing_accounts` (`asaas_subscription_id`);--> statement-breakpoint
CREATE TABLE `bots` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text DEFAULT 'Umi' NOT NULL,
	`company_name` text DEFAULT '' NOT NULL,
	`business_description` text DEFAULT '' NOT NULL,
	`tone` text DEFAULT 'acolhedor' NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`qualification_questions_json` text DEFAULT '[]' NOT NULL,
	`privacy_url` text,
	`vector_store_id` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "bots_status_check" CHECK("bots"."status" in ('draft', 'active', 'paused'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bots_workspace_id_unique` ON `bots` (`workspace_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bots_workspace_id_id_unique` ON `bots` (`workspace_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bots_vector_store_id_unique` ON `bots` (`vector_store_id`);--> statement-breakpoint
CREATE TABLE `checkout_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`asaas_checkout_id` text,
	`external_reference` text NOT NULL,
	`plan_code` text NOT NULL,
	`billing_cycle` text NOT NULL,
	`checkout_url` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "checkout_sessions_plan_code_check" CHECK("checkout_sessions"."plan_code" in ('essential', 'pro', 'scale')),
	CONSTRAINT "checkout_sessions_cycle_check" CHECK("checkout_sessions"."billing_cycle" in ('monthly', 'annual')),
	CONSTRAINT "checkout_sessions_status_check" CHECK("checkout_sessions"."status" in ('pending', 'paid', 'expired', 'canceled', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `checkout_sessions_asaas_checkout_id_unique` ON `checkout_sessions` (`asaas_checkout_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `checkout_sessions_external_reference_unique` ON `checkout_sessions` (`external_reference`);--> statement-breakpoint
CREATE INDEX `checkout_sessions_workspace_status_idx` ON `checkout_sessions` (`workspace_id`,`status`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`wa_contact_id` text NOT NULL,
	`contact_name` text,
	`mode` text DEFAULT 'bot' NOT NULL,
	`opt_in_source` text,
	`opt_in_purpose` text,
	`opt_in_version` text,
	`opt_in_at` integer,
	`opted_out_at` integer,
	`disclosure_sent_at` integer,
	`last_inbound_at` integer,
	`window_expires_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "conversations_mode_check" CHECK("conversations"."mode" in ('bot', 'human', 'closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_workspace_contact_unique` ON `conversations` (`workspace_id`,`wa_contact_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_workspace_id_id_unique` ON `conversations` (`workspace_id`,`id`);--> statement-breakpoint
CREATE INDEX `conversations_workspace_mode_last_inbound_idx` ON `conversations` (`workspace_id`,`mode`,`last_inbound_at`);--> statement-breakpoint
CREATE TABLE `knowledge_files` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`bot_id` text NOT NULL,
	`openai_file_id` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`,`bot_id`) REFERENCES `bots`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "knowledge_files_bytes_check" CHECK("knowledge_files"."bytes" >= 0),
	CONSTRAINT "knowledge_files_status_check" CHECK("knowledge_files"."status" in ('pending', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `knowledge_files_openai_file_id_unique` ON `knowledge_files` (`openai_file_id`);--> statement-breakpoint
CREATE INDEX `knowledge_files_workspace_bot_status_idx` ON `knowledge_files` (`workspace_id`,`bot_id`,`status`);--> statement-breakpoint
CREATE TABLE `lead_records` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`stage` text DEFAULT 'new' NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`summary` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`,`conversation_id`) REFERENCES `conversations`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "lead_records_stage_check" CHECK("lead_records"."stage" in ('new', 'collecting', 'qualified', 'handoff'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lead_records_workspace_conversation_unique` ON `lead_records` (`workspace_id`,`conversation_id`);--> statement-breakpoint
CREATE TABLE `message_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`meta_template_id` text,
	`name` text NOT NULL,
	`language` text DEFAULT 'pt_BR' NOT NULL,
	`category` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_templates_category_check" CHECK("message_templates"."category" in ('utility', 'authentication', 'marketing')),
	CONSTRAINT "message_templates_status_check" CHECK("message_templates"."status" in ('pending', 'approved', 'rejected', 'paused', 'disabled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_templates_workspace_name_language_unique` ON `message_templates` (`workspace_id`,`name`,`language`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_templates_meta_template_id_unique` ON `message_templates` (`meta_template_id`);--> statement-breakpoint
CREATE INDEX `message_templates_workspace_status_idx` ON `message_templates` (`workspace_id`,`status`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`meta_message_id` text,
	`direction` text NOT NULL,
	`type` text DEFAULT 'text' NOT NULL,
	`body` text,
	`status` text NOT NULL,
	`provider_timestamp` integer,
	`content_expires_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`,`conversation_id`) REFERENCES `conversations`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "messages_direction_check" CHECK("messages"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "messages_type_check" CHECK("messages"."type" in ('text', 'template', 'unsupported')),
	CONSTRAINT "messages_status_check" CHECK("messages"."status" in ('received', 'pending', 'sent', 'delivered', 'read', 'failed', 'send_unknown', 'ignored'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_meta_message_id_unique` ON `messages` (`meta_message_id`);--> statement-breakpoint
CREATE INDEX `messages_workspace_conversation_created_idx` ON `messages` (`workspace_id`,`conversation_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_user_id_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `session_expires_at_idx` ON `session` (`expires_at`);--> statement-breakpoint
CREATE TABLE `usage_monthly` (
	`workspace_id` text NOT NULL,
	`month` text NOT NULL,
	`ai_replies` integer DEFAULT 0 NOT NULL,
	`test_replies` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`file_search_calls` integer DEFAULT 0 NOT NULL,
	`meta_messages` integer DEFAULT 0 NOT NULL,
	`cost_micros_usd` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`workspace_id`, `month`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "usage_monthly_month_check" CHECK(length("usage_monthly"."month") = 7 and substr("usage_monthly"."month", 5, 1) = '-'),
	CONSTRAINT "usage_monthly_nonnegative_check" CHECK("usage_monthly"."ai_replies" >= 0 and "usage_monthly"."test_replies" >= 0 and "usage_monthly"."input_tokens" >= 0 and "usage_monthly"."output_tokens" >= 0 and "usage_monthly"."file_search_calls" >= 0 and "usage_monthly"."meta_messages" >= 0 and "usage_monthly"."cost_micros_usd" >= 0)
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
CREATE TABLE `webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text,
	`provider` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	`entity_id` text NOT NULL,
	`status` text DEFAULT 'received' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`processed_at` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "webhook_events_provider_check" CHECK("webhook_events"."provider" in ('meta', 'asaas')),
	CONSTRAINT "webhook_events_status_check" CHECK("webhook_events"."status" in ('received', 'queued', 'processing', 'processed', 'failed')),
	CONSTRAINT "webhook_events_attempts_check" CHECK("webhook_events"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_provider_event_unique` ON `webhook_events` (`provider`,`event_id`);--> statement-breakpoint
CREATE INDEX `webhook_events_status_received_idx` ON `webhook_events` (`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `webhook_events_workspace_idx` ON `webhook_events` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `whatsapp_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`waba_id` text NOT NULL,
	`phone_number_id` text NOT NULL,
	`display_phone` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`last_webhook_at` integer,
	`connected_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "whatsapp_connections_status_check" CHECK("whatsapp_connections"."status" in ('pending', 'connected', 'disconnected', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_connections_workspace_id_unique` ON `whatsapp_connections` (`workspace_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_connections_waba_id_unique` ON `whatsapp_connections` (`waba_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_connections_phone_number_id_unique` ON `whatsapp_connections` (`phone_number_id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'trial_pending' NOT NULL,
	`plan_code` text DEFAULT 'trial' NOT NULL,
	`trial_starts_at` integer,
	`trial_ends_at` integer,
	`export_until` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "workspaces_status_check" CHECK("workspaces"."status" in ('trial_pending', 'trialing', 'active', 'past_due', 'suspended', 'canceled', 'export_only')),
	CONSTRAINT "workspaces_plan_code_check" CHECK("workspaces"."plan_code" in ('trial', 'essential', 'pro', 'scale'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_owner_id_unique` ON `workspaces` (`owner_id`);