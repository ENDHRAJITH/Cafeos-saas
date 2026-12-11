import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    // Menu images are uploaded through server actions (validated server-side, max 5 MB).
    serverActions: { bodySizeLimit: "6mb" },
  },
  // The provisioning worker reads tenant SQL migrations from disk at runtime.
  outputFileTracingIncludes: {
    "/api/cron/provisioning": ["./supabase/tenant/migrations/**"],
    "/platform/tenants": ["./supabase/tenant/migrations/**"],
    "/platform": ["./supabase/tenant/migrations/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
