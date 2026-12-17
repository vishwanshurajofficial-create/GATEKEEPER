export interface LineItem {
  readonly sku: string;
  readonly priceCents: number;
  readonly quantity: number;
}

/** Adds line items and applies a percentage discount to the sum. */
export function totalCents(items: readonly LineItem[], discountPercent = 0): number {
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError(`discountPercent must be between 0 and 100, got ${discountPercent}`);
  }
  const subtotal = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  return Math.round(subtotal * (1 - discountPercent / 100));
}
