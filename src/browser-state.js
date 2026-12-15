// A page can load the standalone 5.x bundle alongside a storefront entry.
// Both copies must observe the same document revisions and pending writes.
export default function browserState(target, key, create) {
  if (!target[key]) Object.defineProperty(target, key, { value: create() });
  return target[key];
}
