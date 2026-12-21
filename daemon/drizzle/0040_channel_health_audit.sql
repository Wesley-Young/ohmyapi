CREATE TYPE "public"."channel_health_dimension" AS ENUM('availability', 'quality');--> statement-breakpoint
CREATE TYPE "public"."channel_health_source" AS ENUM('traffic', 'breaker', 'subscription', 'probe');--> statement-breakpoint
CREATE TYPE "public"."channel_health_status" AS ENUM('healthy', 'degraded', 'unhealthy', 'idle');--> statement-breakpoint
CREATE TABLE "channel_health_buckets" (
	"channel_id" uuid NOT NULL,
	"bucket_start" timestamp with time zone NOT NULL,
	"total_count" integer DEFAULT 0 NOT NULL,
	"success_count" integer DEFAULT 0 NOT NULL,
	"client_error_count" integer DEFAULT 0 NOT NULL,
	"auth_error_count" integer DEFAULT 0 NOT NULL,
	"rate_limit_count" integer DEFAULT 0 NOT NULL,
	"model_not_found_count" integer DEFAULT 0 NOT NULL,
	"timeout_count" integer DEFAULT 0 NOT NULL,
	"upstream_error_count" integer DEFAULT 0 NOT NULL,
	"other_error_count" integer DEFAULT 0 NOT NULL,
	"failover_count" integer DEFAULT 0 NOT NULL,
	"duration_sum_ms" bigint DEFAULT 0 NOT NULL,
	"duration_count" integer DEFAULT 0 NOT NULL,
	"p95_duration_ms" integer,
	"ttft_sum_ms" bigint DEFAULT 0 NOT NULL,
	"ttft_count" integer DEFAULT 0 NOT NULL,
	"p95_ttft_ms" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_health_buckets_channel_id_bucket_start_pk" PRIMARY KEY("channel_id","bucket_start"),
	CONSTRAINT "channel_health_buckets_counts" CHECK ("channel_health_buckets"."total_count" >= 0 and "channel_health_buckets"."success_count" >= 0 and "channel_health_buckets"."client_error_count" >= 0 and "channel_health_buckets"."auth_error_count" >= 0 and "channel_health_buckets"."rate_limit_count" >= 0 and "channel_health_buckets"."model_not_found_count" >= 0 and "channel_health_buckets"."timeout_count" >= 0 and "channel_health_buckets"."upstream_error_count" >= 0 and "channel_health_buckets"."other_error_count" >= 0 and "channel_health_buckets"."failover_count" >= 0 and "channel_health_buckets"."duration_sum_ms" >= 0 and "channel_health_buckets"."duration_count" >= 0 and "channel_health_buckets"."ttft_sum_ms" >= 0 and "channel_health_buckets"."ttft_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "channel_health_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"dimension" "channel_health_dimension" DEFAULT 'availability' NOT NULL,
	"source" "channel_health_source" DEFAULT 'traffic' NOT NULL,
	"previous_status" "channel_health_status" NOT NULL,
	"current_status" "channel_health_status" NOT NULL,
	"score" integer,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_health_events_score" CHECK ("channel_health_events"."score" is null or "channel_health_events"."score" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "channel_health_states" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"status" "channel_health_status" DEFAULT 'idle' NOT NULL,
	"score" integer,
	"availability_status" "channel_health_status" DEFAULT 'idle' NOT NULL,
	"quality_status" "channel_health_status",
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"extensions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_health_states_score" CHECK ("channel_health_states"."score" is null or "channel_health_states"."score" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "channel_health_buckets" ADD CONSTRAINT "channel_health_buckets_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_health_events" ADD CONSTRAINT "channel_health_events_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_health_events" ADD CONSTRAINT "channel_health_events_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_health_states" ADD CONSTRAINT "channel_health_states_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_health_buckets_time_idx" ON "channel_health_buckets" USING btree ("bucket_start");--> statement-breakpoint
CREATE INDEX "channel_health_events_channel_time_idx" ON "channel_health_events" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "channel_health_events_alert_idx" ON "channel_health_events" USING btree ("current_status","acknowledged_at","created_at");--> statement-breakpoint
CREATE INDEX "channel_health_events_time_idx" ON "channel_health_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "request_attempts_channel_time_idx" ON "request_attempts" USING btree ("channel_id","started_at");--> statement-breakpoint
CREATE INDEX "request_attempts_time_idx" ON "request_attempts" USING btree ("started_at");