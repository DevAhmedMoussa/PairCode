/** Where the browser finds the sync server. Defaults to port 4000 on the page's host. */
export function syncUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SYNC_URL;
  if (configured) return configured;
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.hostname}:4000`;
}
