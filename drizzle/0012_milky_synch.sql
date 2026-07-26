ALTER TABLE `bots` ADD `offering_type` text
CONSTRAINT "bots_offering_type_check"
CHECK (`offering_type` is null or `offering_type` in ('services', 'products', 'both'));--> statement-breakpoint
UPDATE `bots`
SET `offering_type` = CASE
	WHEN EXISTS (
		SELECT 1 FROM `products` p WHERE p.`workspace_id` = `bots`.`workspace_id`
	) THEN 'products'
	ELSE 'services'
END;--> statement-breakpoint
UPDATE `bots`
SET `onboarded_at` = null
WHERE `onboarded_at` is not null
	AND NOT EXISTS (
		SELECT 1 FROM `audit_events` a
		WHERE a.`workspace_id` = `bots`.`workspace_id` AND a.`kind` = 'agent.test.completed'
	)
	AND NOT EXISTS (
		SELECT 1 FROM `whatsapp_connections` w
		WHERE w.`workspace_id` = `bots`.`workspace_id`
			AND (w.`status` = 'connected' OR w.`connected_at` is not null)
	);--> statement-breakpoint
UPDATE `bots`
SET `onboarded_at` = coalesce(
	(
		SELECT min(a.`created_at`) FROM `audit_events` a
		WHERE a.`workspace_id` = `bots`.`workspace_id` AND a.`kind` = 'agent.test.completed'
	),
	(
		SELECT min(coalesce(w.`connected_at`, w.`updated_at`, w.`created_at`))
		FROM `whatsapp_connections` w
		WHERE w.`workspace_id` = `bots`.`workspace_id`
			AND (w.`status` = 'connected' OR w.`connected_at` is not null)
	),
	`updated_at`
)
WHERE `onboarded_at` is null
	AND (EXISTS (
		SELECT 1 FROM `audit_events` a
		WHERE a.`workspace_id` = `bots`.`workspace_id` AND a.`kind` = 'agent.test.completed'
	)
	OR EXISTS (
		SELECT 1 FROM `whatsapp_connections` w
		WHERE w.`workspace_id` = `bots`.`workspace_id`
			AND (w.`status` = 'connected' OR w.`connected_at` is not null)
	));--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_knowledge_insert`
AFTER INSERT ON `knowledge_files`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `id` = NEW.`bot_id` AND `workspace_id` = NEW.`workspace_id`;
END;--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_knowledge_update`
AFTER UPDATE ON `knowledge_files`
WHEN OLD.`openai_file_id` IS NOT NEW.`openai_file_id`
	OR OLD.`name` IS NOT NEW.`name`
	OR OLD.`media_type` IS NOT NEW.`media_type`
	OR OLD.`bytes` IS NOT NEW.`bytes`
	OR OLD.`status` IS NOT NEW.`status`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `id` = NEW.`bot_id` AND `workspace_id` = NEW.`workspace_id`;
END;--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_knowledge_delete`
AFTER DELETE ON `knowledge_files`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `id` = OLD.`bot_id` AND `workspace_id` = OLD.`workspace_id`;
END;--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_product_insert`
AFTER INSERT ON `products`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `workspace_id` = NEW.`workspace_id`;
END;--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_product_update`
AFTER UPDATE ON `products`
WHEN OLD.`sku` IS NOT NEW.`sku`
	OR OLD.`name` IS NOT NEW.`name`
	OR OLD.`description` IS NOT NEW.`description`
	OR OLD.`price_cents` IS NOT NEW.`price_cents`
	OR OLD.`currency` IS NOT NEW.`currency`
	OR OLD.`options_json` IS NOT NEW.`options_json`
	OR OLD.`available` IS NOT NEW.`available`
	OR OLD.`image_key` IS NOT NEW.`image_key`
	OR OLD.`image_media_type` IS NOT NEW.`image_media_type`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `workspace_id` = NEW.`workspace_id`;
END;--> statement-breakpoint
CREATE TRIGGER `bots_touch_after_product_delete`
AFTER DELETE ON `products`
BEGIN
	UPDATE `bots` SET `updated_at` = max(unixepoch() * 1000, `updated_at` + 1)
	WHERE `workspace_id` = OLD.`workspace_id`;
END;
