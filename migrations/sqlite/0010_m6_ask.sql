CREATE TABLE `ask_chats` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text,
	`origin` text NOT NULL,
	`session_id` text,
	`word_id` text,
	`context` text,
	`day` text NOT NULL,
	`preview` text,
	`message_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ask_user_updated` ON `ask_chats` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `ask_user_card` ON `ask_chats` (`user_id`,`session_id`,`word_id`);--> statement-breakpoint
CREATE TABLE `ask_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`blocks` text,
	`chips` text,
	`reply_to` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `askm_chat` ON `ask_messages` (`chat_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `askm_user` ON `ask_messages` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `user_words` ADD `source_chat_id` text;