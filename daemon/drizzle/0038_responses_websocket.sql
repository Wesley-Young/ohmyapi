CREATE TYPE "public"."responses_websocket_mode" AS ENUM('off', 'passthrough');--> statement-breakpoint
CREATE TYPE "public"."request_transport" AS ENUM('http', 'websocket');--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "responses_websocket_mode" "responses_websocket_mode" DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "transport" "request_transport" DEFAULT 'http' NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_responses_ws_type" CHECK ("channels"."type" <> 'aggregate' or "channels"."responses_websocket_mode" = 'off');