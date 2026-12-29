import { useEffect, useRef } from "react";

type ModalEntry = {
  close: () => void;
  locked: () => boolean;
};

const registry = new Map<string, ModalEntry>();

export function registerModal(id: string, entry: ModalEntry) {
  registry.set(id, entry);
  return () => {
    if (registry.get(id) === entry) registry.delete(id);
  };
}

export function takeModal(id: string) {
  for (const [otherId, entry] of registry) {
    if (otherId === id) continue;
    if (entry.locked()) return false;
  }
  for (const [otherId, entry] of [...registry]) {
    if (otherId === id) continue;
    entry.close();
  }
  return true;
}

export function useModalPresence(id: string, open: boolean, close: () => void, locked = false) {
  const closeRef = useRef(close);
  const lockedRef = useRef(locked);
  closeRef.current = close;
  lockedRef.current = locked;

  useEffect(() => {
    if (!open) return;
    return registerModal(id, {
      close: () => closeRef.current(),
      locked: () => lockedRef.current,
    });
  }, [id, open]);
}
