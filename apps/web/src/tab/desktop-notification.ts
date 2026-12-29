/** Null in a browser without notifications, and on a page that is not secure. */
const browserNotification = (): typeof Notification | null =>
  "Notification" in globalThis ? globalThis.Notification : null;

export const canAskForNotifications = (): boolean =>
  browserNotification()?.permission === "default";

/** Call it only after a click. Browsers refuse the question at other times. */
export async function askForNotifications(): Promise<void> {
  await browserNotification()?.requestPermission();
}

/**
 * Shows a notification of the operating system, if the owner permitted it. The browser shows two
 * notifications with the same tag only one time, so a second tab does not repeat it.
 */
export function showNotification(text: string, tag: string): void {
  const Browser = browserNotification();
  if (Browser?.permission !== "granted") return;
  try {
    const notification = new Browser("New mail", { body: text, tag });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch {
    // Chrome on Android refuses this constructor. The page still shows the text.
  }
}
