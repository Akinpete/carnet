ALTER TABLE `ask_chats` ADD `journal_date` text;--> statement-breakpoint
CREATE INDEX `ask_user_journal` ON `ask_chats` (`user_id`,`journal_date`);