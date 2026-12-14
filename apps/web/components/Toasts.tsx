"use client";
import { createContext, useCallback, useContext, useState } from "react";

type Toast = { id: number; body: React.ReactNode };
const Ctx = createContext<(body: React.ReactNode) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((body: React.ReactNode) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, body }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 6000);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="toast">
            {t.body}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
