const items = [];

export function saveItem(item) {
  items.push(item);
}

export function listItems() {
  return items.slice();
}
