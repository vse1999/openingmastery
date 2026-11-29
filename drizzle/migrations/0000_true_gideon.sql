CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`fen` text NOT NULL,
	`uci` text NOT NULL,
	`san` text NOT NULL,
	`due` integer NOT NULL,
	`stability` real DEFAULT 0 NOT NULL,
	`difficulty` real DEFAULT 0 NOT NULL,
	`elapsed_days` integer DEFAULT 0 NOT NULL,
	`scheduled_days` integer DEFAULT 0 NOT NULL,
	`reps` integer DEFAULT 0 NOT NULL,
	`lapses` integer DEFAULT 0 NOT NULL,
	`state` integer DEFAULT 0 NOT NULL,
	`last_review` integer,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cards_course_fen_uci_unique` ON `cards` (`course_id`,`fen`,`uci`);--> statement-breakpoint
CREATE INDEX `cards_course_due_idx` ON `cards` (`course_id`,`due`);--> statement-breakpoint
CREATE TABLE `chapters` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`idx` integer NOT NULL,
	`title` text NOT NULL,
	`detected_color` text NOT NULL,
	`color_override` text,
	`line_count` integer DEFAULT 0 NOT NULL,
	`is_exercise` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chapters_course_idx_unique` ON `chapters` (`course_id`,`idx`);--> statement-breakpoint
CREATE INDEX `chapters_course_idx` ON `chapters` (`course_id`);--> statement-breakpoint
CREATE TABLE `courses` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`chapter_count` integer DEFAULT 0 NOT NULL,
	`line_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `explorer_cache` (
	`cache_key` text PRIMARY KEY NOT NULL,
	`data` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `line_progress` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`chapter_idx` integer NOT NULL,
	`line_id` text NOT NULL,
	`learned_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `line_progress_course_line_unique` ON `line_progress` (`course_id`,`line_id`);--> statement-breakpoint
CREATE INDEX `line_progress_course_idx` ON `line_progress` (`course_id`);--> statement-breakpoint
CREATE TABLE `node_edits` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`chapter_idx` integer NOT NULL,
	`node_id` text NOT NULL,
	`comment` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `node_edits_course_node_unique` ON `node_edits` (`course_id`,`node_id`);--> statement-breakpoint
CREATE INDEX `node_edits_course_chapter_idx` ON `node_edits` (`course_id`,`chapter_idx`);--> statement-breakpoint
CREATE TABLE `review_log` (
	`id` text PRIMARY KEY NOT NULL,
	`card_id` text,
	`course_id` text NOT NULL,
	`rating` integer NOT NULL,
	`timestamp` integer NOT NULL,
	`mode` text NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `review_log_ts_idx` ON `review_log` (`timestamp`);--> statement-breakpoint
CREATE INDEX `review_log_course_mode_idx` ON `review_log` (`course_id`,`mode`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
