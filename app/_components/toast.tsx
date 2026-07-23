"use client";

import { useEffect, useState } from "react";

export type ToastType = "success" | "error" | "info";

type ToastItem = { id: number; message: string; type: ToastType };

// ponytail: module-level store + listener set, no React context. Lets the
// 1687-line UmiExperience call `toast.success(...)` from any handler without
// splitting the component or threading a provider through its hooks.
const listeners = new Set<(items: ToastItem[]) => void>();
let items: ToastItem[] = [];
let nextId = 1;

function emit() {
  const snapshot = [...items];
  for (const listener of listeners) listener(snapshot);
}

function remove(id: number) {
  items = items.filter((item) => item.id !== id);
  emit();
}

type ToastApi = {
  show: (message: string, type?: ToastType, ms?: number) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
};

export const toast: ToastApi = {
  show(message, type = "info", ms = 4_000) {
    const id = nextId++;
    items = [...items, { id, message, type }];
    emit();
    window.setTimeout(() => remove(id), ms);
  },
  success(message) {
    this.show(message, "success");
  },
  error(message) {
    this.show(message, "error", 6_000);
  },
  info(message) {
    this.show(message, "info");
  },
};

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>([]);
  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return (
    <div className="toaster" role="region" aria-label="Notificações" aria-live="polite">
      {list.map((item) => (
        <div key={item.id} className={`toast toast-${item.type}`} role={item.type === "error" ? "alert" : "status"}>
          <span>{item.message}</span>
          <button type="button" className="toast-close" aria-label="Fechar notificação" onClick={() => remove(item.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
