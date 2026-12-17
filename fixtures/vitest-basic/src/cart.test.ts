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

test("rounds to the nearest cent", () => {
  expect(totalCents([{ sku: "C-3", priceCents: 101, quantity: 1 }], 33)).toBe(68);
});

test("rejects an out-of-range discount", () => {
  expect(() => totalCents(items, 101)).toThrow(RangeError);
});
