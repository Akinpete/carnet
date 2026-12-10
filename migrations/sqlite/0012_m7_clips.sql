CREATE TABLE `clips` (
	`id` text PRIMARY KEY NOT NULL,
	`word_id` text NOT NULL,
	`source` text NOT NULL,
	`sentence_id` text NOT NULL,
	`text` text NOT NULL,
	`form` text NOT NULL,
	`audio_id` text NOT NULL,
	`licence` text NOT NULL,
	`author` text NOT NULL,
	`attribution_url` text,
	`download_url` text NOT NULL,
	`audio_key` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `clips_word_audio` ON `clips` (`word_id`,`audio_id`);--> statement-breakpoint
CREATE INDEX `clips_word` ON `clips` (`word_id`);