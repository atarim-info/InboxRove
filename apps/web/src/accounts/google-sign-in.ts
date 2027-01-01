import type { ApiClient } from "@inboxrove/client";

const GOOGLE_ORIGIN = "https://accounts.google.com";

/** Leaves this page and opens the sign-in page of Google. Google sends the browser back later. */
export async function openGoogleSignIn(api: ApiClient, accountId: string): Promise<void> {
  const { authorizationUrl } = await api.request("authorizeAccount", { params: { id: accountId } });
  if (new URL(authorizationUrl).origin !== GOOGLE_ORIGIN) throw new Error("Wrong sign-in address");
  window.location.assign(authorizationUrl);
}
