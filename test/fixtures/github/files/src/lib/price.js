export function totalPrice(items) {
  const cents = items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.qty, 0);
  return cents / 100;
}
