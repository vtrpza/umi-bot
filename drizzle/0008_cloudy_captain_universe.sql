ALTER TABLE `whatsapp_connections`
ADD `provider` text DEFAULT 'meta' NOT NULL
CHECK (`provider` IN ('meta', 'baileys'));
