declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    AI?: Ai;
    MEAL_EMBEDDINGS?: VectorizeIndex;
    DEV_TOKEN: string;
    DEV_USER_ID: string;
    ENABLE_OAUTH: string;
    ENABLE_DEV_AUTH: string;
    JWT_SECRET: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    INTEGRATION_SECRET: string;
    PRICE_BATCH_LOOKUP?: string;
    STRAVA_CLIENT_ID?: string;
    STRAVA_CLIENT_SECRET?: string;
    STRAVA_DATA_RETENTION_DAYS?: string;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
