#!/usr/bin/env bash
# Regression demo setup.
# Creates a throwaway local Git repository with two commits:
#   base: percentage discount (all tests pass)
#   pr:   flat-cent discount (one test fails)
#
# Expected result: REGRESSION_INTRODUCED, exit code 1.
#
# Run from this directory:
#   ./setup.sh                      # builds /tmp/gk-regression-demo/repo
#   npm run investigate -- --repository /tmp/gk-regression-demo/repo \
#       --base <base-sha> --pr <pr-sha> --command "npx vitest run --reporter=json"
#
# Docker must be running. This example output below is illustrative until
# executed against a real Docker daemon.

set -euo pipefail

ROOT="/tmp/gk-regression-demo"
REPO="$ROOT/repo"

rm -rf "$ROOT"
mkdir -p "$ROOT/src"

cat > "$ROOT/package.json" <<'JSON'
{
  "name": "gatekeeper-regression-demo",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "vitest run" },
  "devDependencies": { "vitest": "^3.2.4" }
}
JSON

cat > "$ROOT/vitest.config.ts" <<'TS'
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], watch: false, pool: "forks", poolOptions: { forks: { singleFork: true } } }
});
TS

cat > "$ROOT/src/cart.ts" <<'TS'
export interface LineItem {
  readonly sku: string;
  readonly priceCents: number;
  readonly quantity: number;
}

export function totalCents(items: readonly LineItem[], discountPercent = 0): number {
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError(`discountPercent must be between 0 and 100, got ${discountPercent}`);
  }
  const subtotal = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  return Math.round(subtotal * (1 - discountPercent / 100));
}
TS

cat > "$ROOT/src/cart.test.ts" <<'TS'
import { expect, test } from "vitest";
import { totalCents, type LineItem } from "./cart";

const items: LineItem[] = [
  { sku: "A-1", priceCents: 1999, quantity: 2 },
  { sku: "B-2", priceCents: 500, quantity: 1 }
];

test("sums line items", () => {
  expect(totalCents(items)).toBe(4498);
});

test("applies a percentage discount", () => {
  expect(totalCents(items, 10)).toBe(4048);
});

test("rejects an out-of-range discount", () => {
  expect(() => totalCents(items, 101)).toThrow(RangeError);
});
TS

git -C "$ROOT" init -q --initial-branch=main
git -C "$ROOT" config user.email "demo@gatekeeper.invalid"
git -C "$ROOT" config user.name "GATEKEEPER Demo"

git -C "$ROOT" add -A
git -C "$ROOT" -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -q -m "base: percentage discount"
BASE_SHA=$(git -C "$ROOT" rev-parse HEAD)

# Introduce the defect: discount applied as a flat cent amount.
cat > "$ROOT/src/cart.ts" <<'TS'
export interface LineItem {
  readonly sku: string;
  readonly priceCents: number;
  readonly quantity: number;
}

export function totalCents(items: readonly LineItem[], discountPercent = 0): number {
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError(`discountPercent must be between 0 and 100, got ${discountPercent}`);
  }
  const subtotal = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  // Deliberate defect: flat cent amount instead of a percentage.
  return subtotal - discountPercent;
}
TS

git -C "$ROOT" add -A
git -C "$ROOT" -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -q -m "pr: apply the discount as a flat amount"
PR_SHA=$(git -C "$ROOT" rev-parse HEAD)

cat > "$ROOT/env.sh" <<ENV
export GK_REPO="$ROOT"
export GK_BASE="$BASE_SHA"
export GK_PR="$PR_SHA"
ENV

echo "Demo repository ready at $REPO"
echo "BASE_SHA=$BASE_SHA"
echo "PR_SHA  =$PR_SHA"
echo ""
echo "Source env.sh then run:"
echo "  source $ROOT/env.sh"
echo "  npm run investigate -- --repository \$GK_REPO --base \$GK_BASE --pr \$GK_PR --command \"npx vitest run --reporter=json\""
