CREATE TABLE "provider_usage" (
	"provider" text NOT NULL,
	"period" text NOT NULL,
	"credits" double precision DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "provider_usage_provider_period_pk" PRIMARY KEY("provider","period"),
	CONSTRAINT "provider_usage_credits" CHECK ("provider_usage"."credits" >= 0)
);
