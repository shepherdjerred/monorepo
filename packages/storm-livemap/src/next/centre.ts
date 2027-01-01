/** Scrolls the list around an item until the item is in its middle. */
export function centre(
  item: HTMLElement,
  behavior: ScrollBehavior = "instant",
): void {
  const list = item.parentElement;
  list?.scrollTo({
    left: item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2,
    behavior,
  });
}
