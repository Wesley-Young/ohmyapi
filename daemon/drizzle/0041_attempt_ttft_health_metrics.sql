ALTER TABLE "channel_health_buckets" ADD COLUMN "p50_ttft_ms" integer;--> statement-breakpoint
ALTER TABLE "request_attempts" ADD COLUMN "ttft_ms" integer;--> statement-breakpoint
ALTER TABLE "request_attempts" ADD CONSTRAINT "request_attempt_ttft_nonnegative" CHECK ("request_attempts"."ttft_ms" is null or "request_attempts"."ttft_ms" >= 0);