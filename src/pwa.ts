import { useSyncExternalStore } from 'react';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

// The browser offers installation once, soon after the page loads. The state is kept here
// rather than in a component, so the settings screen can still use an offer made earlier.
let installEvent: InstallPrompt | null = null;
let state = {
  canInstall: false,
  installed: window.matchMedia('(display-mode: standalone)').matches,
  // A newer app version took over the page's files; a reload shows it.
  waiting: false,
};
const listeners = new Set<() => void>();
function set(patch: Partial<typeof state>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installEvent = event as InstallPrompt;
  set({ canInstall: true });
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  set({ canInstall: false, installed: true });
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // The first worker of a new visitor is not an update.
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) set({ waiting: true });
    controlled = true;
  });
  navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      // An installed app can stay open for days without a navigation that checks for updates.
      let checkedAt = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - checkedAt < 3600_000) return;
        checkedAt = Date.now();
        void registration.update().catch(() => {});
      });
    })
    .catch(() => {
      /* App remains usable when browser policy disallows installation. */
    });
}

async function install() {
  if (!installEvent) return false;
  const event = installEvent;
  await event.prompt();
  await event.userChoice;
  installEvent = null;
  set({ canInstall: false });
  return true;
}
const update = () => location.reload();

export function usePwa() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
  return { ...current, install, update };
}
