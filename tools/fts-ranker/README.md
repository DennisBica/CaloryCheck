# `fts-ranker` (Rust → WebAssembly)

High-speed WebAssembly candidate scorer and ranker for openCalory's SQLite FTS5 food search (`src/lib/foods/fts-query.ts`).

Compiled once to `public/wasm/fts-ranker.wasm` (~199 KB), it accelerates food search candidate scoring and fuzzy typo ranking across **both** the browser OPFS Web Worker (`src/lib/foods/catalog-worker.ts`) and the Next.js server fallback (`src/lib/foods/server-catalog.ts`)—including Vercel serverless and multi-arch Alpine Docker—without requiring a native toolchain at deploy time.

## Prerequisites

- Rust toolchain (`cargo` / `rustup`)
- WebAssembly target:
  ```bash
  rustup target add wasm32-unknown-unknown
  ```

## Build & Test

From the repository root:

```bash
# Build release WASM and copy to public/wasm/fts-ranker.wasm
npm run rust:fts-ranker

# Run Rust unit tests
cargo test --manifest-path tools/fts-ranker/Cargo.toml

# Run TypeScript ↔ Rust-WASM parity tests
npx vitest run src/lib/foods/__tests__/fts-ranker-wasm.test.ts
```

## Exported WASM ABI

- `memory`: Linear WebAssembly memory shared with JS.
- `alloc_input(min_cap: u32) -> *mut u8`: Ensures the reusable input buffer can hold `min_cap` bytes and returns its pointer.
- `rank_candidates_bin(in_len: u32) -> u32`: Parses the binary-encoded query and candidates, scores and stably sorts them with exact JS parity, writes the top `limit` 0-based indices into the output buffer, and returns the count (or `u32::MAX` on malformed input).
- `output_ptr() -> *const u32`: Returns the pointer to the output `u32` candidate index slice.
