import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  ...(process.env.DOCKER_BUILD === "1" ? { output: "standalone" as const } : {}),
  experimental: {
    optimizePackageImports: ["lucide-react", "motion"],
  },
  outputFileTracingIncludes: {
    "/api/foods/manifest": ["./public/data/catalog-manifest.json"],
    "/api/foods/catalog": [
      "./public/data/food-catalog.db.gz",
      "./public/data/catalog-manifest.json",
    ],
    "/api/foods/search": [
      "./public/data/food-catalog.db.gz",
      "./public/data/catalog-manifest.json",
    ],
    "/api/foods/barcode/**": [
      "./public/data/food-catalog.db.gz",
      "./public/data/catalog-manifest.json",
    ],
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
