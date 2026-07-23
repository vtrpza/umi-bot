CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`sku` text,
	`name` text NOT NULL,
	`description` text,
	`price_cents` integer NOT NULL,
	`currency` text DEFAULT 'BRL' NOT NULL,
	`options_json` text,
	`available` integer DEFAULT true NOT NULL,
	`image_key` text NOT NULL,
	`image_media_type` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "products_name_check" CHECK(length(trim("products"."name")) > 0),
	CONSTRAINT "products_sku_check" CHECK("products"."sku" is null or length(trim("products"."sku")) > 0),
	CONSTRAINT "products_price_cents_check" CHECK("products"."price_cents" >= 0),
	CONSTRAINT "products_currency_check" CHECK("products"."currency" = 'BRL'),
	CONSTRAINT "products_options_json_check" CHECK("products"."options_json" is null or json_valid("products"."options_json")),
	CONSTRAINT "products_available_check" CHECK("products"."available" in (0, 1)),
	CONSTRAINT "products_image_check" CHECK(length(trim("products"."image_key")) > 0 and "products"."image_media_type" like 'image/%')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `products_workspace_sku_unique` ON `products` (`workspace_id`,`sku`);--> statement-breakpoint
CREATE INDEX `products_workspace_available_updated_idx` ON `products` (`workspace_id`,`available`,`updated_at`);--> statement-breakpoint
CREATE INDEX `products_workspace_name_idx` ON `products` (`workspace_id`,`name`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`meta_message_id` text,
	`provider_media_id` text,
	`media_key` text,
	`media_type` text,
	`direction` text NOT NULL,
	`type` text DEFAULT 'text' NOT NULL,
	`body` text,
	`status` text NOT NULL,
	`provider_timestamp` integer,
	`content_expires_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`workspace_id`,`conversation_id`) REFERENCES `conversations`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "messages_direction_check" CHECK("__new_messages"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "messages_type_check" CHECK("__new_messages"."type" in ('text', 'image', 'audio', 'template', 'unsupported')),
	CONSTRAINT "messages_status_check" CHECK("__new_messages"."status" in ('received', 'pending', 'sent', 'delivered', 'read', 'failed', 'send_unknown', 'ignored'))
);
--> statement-breakpoint
INSERT INTO `__new_messages`("id", "workspace_id", "conversation_id", "meta_message_id", "direction", "type", "body", "status", "provider_timestamp", "content_expires_at", "created_at", "updated_at") SELECT "id", "workspace_id", "conversation_id", "meta_message_id", "direction", "type", "body", "status", "provider_timestamp", "content_expires_at", "created_at", "updated_at" FROM `messages`;--> statement-breakpoint
DROP TABLE `messages`;--> statement-breakpoint
ALTER TABLE `__new_messages` RENAME TO `messages`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `messages_meta_message_id_unique` ON `messages` (`meta_message_id`);--> statement-breakpoint
CREATE INDEX `messages_workspace_conversation_created_idx` ON `messages` (`workspace_id`,`conversation_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `audio_disclosure_sent_at` integer;
