/** The tab is small, so the icon has at most two digits. */
const countText = (count: number): string => (count > 99 ? "99+" : String(count));

/** Returns the icon of the browser tab: an envelope, and a red label when there is new mail. */
export function tabIconUrl(newCount: number): string {
  const text = countText(newCount);
  const label =
    newCount > 0
      ? `<rect x="${text.length === 1 ? 12 : 2}" y="11" width="${text.length === 1 ? 20 : 30}" height="21" rx="5" fill="#b3261e"/>` +
        `<text x="${text.length === 1 ? 22 : 17}" y="28" font-family="Arial,sans-serif" font-weight="700" font-size="${text.length === 3 ? 15 : 19}" text-anchor="middle" fill="#fff">${text}</text>`
      : "";
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<rect x="1" y="4" width="30" height="24" rx="3" fill="#d6b575" stroke="#252824" stroke-width="2"/>' +
    '<path d="m2 7 14 11L30 7" fill="none" stroke="#252824" stroke-width="2.5"/>' +
    `${label}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function showTabIcon(newCount: number, page: Document = document): void {
  let link = page.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = page.createElement("link");
    link.rel = "icon";
    page.head.append(link);
  }
  link.href = tabIconUrl(newCount);
}
