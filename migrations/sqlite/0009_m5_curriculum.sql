CREATE TABLE `curriculum_state` (
	`user_id` text PRIMARY KEY NOT NULL,
	`stage` integer DEFAULT 1 NOT NULL,
	`credits` text NOT NULL,
	`stage_started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
