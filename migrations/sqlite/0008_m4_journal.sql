CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`entry_date` text NOT NULL,
	`position` integer NOT NULL,
	`english` text NOT NULL,
	`french` text,
	`mode` text NOT NULL,
	`attempt` text,
	`hint` text,
	`correction` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `je_user_date` ON `journal_entries` (`user_id`,`entry_date`,`position`);