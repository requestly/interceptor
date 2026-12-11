import { trackSettingsToggled } from "modules/analytics/events/misc/settings";
import { useState } from "react";
import SettingsItem from "./SettingsItem";
import { useRBAC } from "features/rbac";

// modules/analytics reads this key and stops tracking when it is "disabled".
const STORAGE_KEY = "dataCollectionStatus";

const DataCollection = () => {
  const { validatePermission } = useRBAC();
  const { isValidPermission } = validatePermission("global_settings", "update");
  const [isEnabled, setIsEnabled] = useState(() => localStorage.getItem(STORAGE_KEY) !== "disabled");

  const handleChange = () => {
    const status = isEnabled ? "disabled" : "enabled";
    localStorage.setItem(STORAGE_KEY, status);
    setIsEnabled(!isEnabled);
    trackSettingsToggled("data_collection", status);
    // Trackers (Amplitude, session replay, GA) start at page load and read the
    // flag then; reload so the choice applies to them right away.
    window.location.reload();
  };

  return (
    <SettingsItem
      disabled={!isValidPermission}
      isActive={isEnabled}
      onChange={handleChange}
      title="Help improve Requestly"
      caption="Anonymous usage data helps the Requestly team prioritize fixes and features."
    />
  );
};

export default DataCollection;
