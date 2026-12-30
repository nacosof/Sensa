import { CaptureModal } from "../features/capture/CaptureModal";
import { CaptureModalProvider } from "../features/capture/CaptureModalContext";
import { AudioPlayerProvider } from "../features/memory/AudioPlayer";
import { SettingsModalProvider } from "../features/settings/SettingsModalContext";
import { PreferencesProvider, usePreferences } from "../shared/preferences/PreferencesProvider";
import { TitleBar } from "../shared/layout/TitleBar";
import { AppRouter } from "./router";
import "./styles/index.css";

function AppReady() {
  const { ready } = usePreferences();

  if (!ready) {
    return (
      <div className="setup-boot">
        <TitleBar navCollapsed onToggleNav={() => undefined} />
      </div>
    );
  }

  return (
    <SettingsModalProvider>
      <CaptureModalProvider>
        <AppRouter />
        <CaptureModal />
      </CaptureModalProvider>
    </SettingsModalProvider>
  );
}

export function App() {
  return (
    <PreferencesProvider>
      <AudioPlayerProvider>
        <AppReady />
      </AudioPlayerProvider>
    </PreferencesProvider>
  );
}
