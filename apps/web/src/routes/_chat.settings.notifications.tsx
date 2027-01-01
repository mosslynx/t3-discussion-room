import { createFileRoute } from "@tanstack/react-router";

import { NotificationsSettingsPanel } from "../components/settings/SettingsPanels";

function SettingsNotificationsRoute() {
  return <NotificationsSettingsPanel />;
}

export const Route = createFileRoute("/_chat/settings/notifications")({
  component: SettingsNotificationsRoute,
});
