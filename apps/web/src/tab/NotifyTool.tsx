import { useState } from "react";
import { BellIcon } from "../components/icons.js";
import { ToolButton } from "../components/Toolbar.js";
import { askForNotifications, canAskForNotifications } from "./desktop-notification.js";

/** Asks for the permission to show notifications. It disappears after the owner decided. */
export function NotifyTool() {
  const [canAsk, setCanAsk] = useState(canAskForNotifications);
  if (!canAsk) return null;
  const ask = async () => {
    await askForNotifications();
    setCanAsk(canAskForNotifications());
  };
  return (
    <ToolButton icon={<BellIcon />} onClick={() => void ask()}>
      Notify me
    </ToolButton>
  );
}
