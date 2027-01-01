import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { takeModal } from "../../shared/exclusiveModal";

type CaptureModalContextValue = {
  open: boolean;
  parentId: string | null;
  openCapture: (parentId?: string | null) => void;
  closeCapture: () => void;
  memoryEpoch: number;
  lastCapturedId: string | null;
  bumpMemory: (id?: string | null) => void;
};

const CaptureModalContext = createContext<CaptureModalContextValue | null>(null);

export function CaptureModalProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [parentId, setParentId] = useState<string | null>(null);
  const [memoryEpoch, setMemoryEpoch] = useState(0);
  const [lastCapturedId, setLastCapturedId] = useState<string | null>(null);

  const openCapture = useCallback((nextParentId?: string | null) => {
    if (!takeModal("capture")) return;
    const trimmed = nextParentId?.trim() ?? "";
    setParentId(trimmed || null);
    setOpen(true);
  }, []);
  const closeCapture = useCallback(() => {
    setOpen(false);
    setParentId(null);
  }, []);
  const bumpMemory = useCallback((id?: string | null) => {
    setLastCapturedId(id ?? null);
    setMemoryEpoch((value) => value + 1);
  }, []);

  const value = useMemo(
    () => ({
      open,
      parentId,
      openCapture,
      closeCapture,
      memoryEpoch,
      lastCapturedId,
      bumpMemory,
    }),
    [open, parentId, openCapture, closeCapture, memoryEpoch, lastCapturedId, bumpMemory],
  );

  return <CaptureModalContext.Provider value={value}>{children}</CaptureModalContext.Provider>;
}

export function useCaptureModal() {
  const ctx = useContext(CaptureModalContext);
  if (!ctx) throw new Error("CaptureModalProvider missing");
  return ctx;
}
