CREATE TYPE "public"."responses_request_compression" AS ENUM('off', 'zstd');--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "responses_request_compression" "responses_request_compression" DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_responses_compression_type" CHECK ("channels"."type" <> 'aggregate' or "channels"."responses_request_compression" = 'off');--> statement-breakpoint
UPDATE "channels"
SET "responses_request_compression" = 'zstd'
FROM "subscription_accounts"
WHERE "channels"."type" = 'subscription'
  AND "channels"."subscription_account_id" = "subscription_accounts"."id"
  AND "subscription_accounts"."provider" = 'openai'
  AND EXISTS (
    SELECT 1 FROM "channel_endpoints"
    WHERE "channel_endpoints"."channel_id" = "channels"."id"
      AND "channel_endpoints"."endpoint" = '/v1/responses'
  );