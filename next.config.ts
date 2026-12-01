import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

function computeCatalogWorkerHash(): string {
  const workerPath = path.join(process.cwd(), "public", "wasm", "catalog-worker.js");
  try {
    const bytes = fs.readFileSync(workerPath);
    return crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  } catch {
    return "";
  }
}

const catalogWorkerHash = computeCatalogWorkerHash();

const nextConfig: NextConfig = {
  ...(process.env.DOCKER_BUILD === "1" ? { output: "standalone" as const } : {}),
  env: {
    ...(catalogWorkerHash ? { NEXT_PUBLIC_CATALOG_WORKER_HASH: catalogWorkerHash } : {}),
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "motion"],
  },
  outputFileTracingExcludes: {
    "/api/foods/manifest": ["./public/data/food-catalog.db.gz"],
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
      "./public/wasm/fts-ranker.wasm",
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
