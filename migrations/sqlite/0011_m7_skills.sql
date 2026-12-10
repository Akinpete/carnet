DROP INDEX `sess_slot`;--> statement-breakpoint
ALTER TABLE `sessions_generated` ADD `skill` text;--> statement-breakpoint
CREATE UNIQUE INDEX `sess_slot` ON `sessions_generated` (`user_id`,`for_date`,`slot`) WHERE slot in ('morning', 'midday', 'evening');--> statement-breakpoint
ALTER TABLE `reviews` ADD `card_type` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `skill` text;