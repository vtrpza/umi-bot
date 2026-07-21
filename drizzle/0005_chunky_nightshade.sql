ALTER TABLE `billing_accounts` ADD `checkout_session_id` text;--> statement-breakpoint
UPDATE `billing_accounts` AS `billing`
SET `checkout_session_id` = (
  SELECT `checkout`.`id`
  FROM `checkout_sessions` AS `checkout`
  WHERE `checkout`.`workspace_id` = `billing`.`workspace_id`
    AND (
      (`billing`.`status` = 'pending' AND `checkout`.`status` = 'pending')
      OR (`billing`.`status` <> 'pending' AND `checkout`.`status` = 'paid')
    )
  ORDER BY `checkout`.`updated_at` DESC, `checkout`.`created_at` DESC, `checkout`.`id` DESC
  LIMIT 1
)
WHERE `checkout_session_id` IS NULL;--> statement-breakpoint
INSERT OR IGNORE INTO `audit_events` (`id`, `workspace_id`, `kind`, `metadata`)
SELECT 'migration:billing-checkout-unresolved:' || `workspace_id`, `workspace_id`,
  'billing.migration_manual_review', '{}'
FROM `billing_accounts`
WHERE `checkout_session_id` IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `billing_accounts_checkout_session_id_unique` ON `billing_accounts` (`checkout_session_id`);
