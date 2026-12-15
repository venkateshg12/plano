import { IS_DEV } from "@/constants/env";
import { useAuthStore } from "./auth.store";
import { useEditorStore } from "./editor.store";
import { useServerStore } from "./server.store";

export { useAuthStore, useEditorStore, useServerStore };

// Central Store Registry for development environment browser inspection
if (IS_DEV && typeof window !== "undefined") {
  const stores: Record<string, unknown> = {
    useAuthStore,
    useEditorStore,
    useServerStore,
  };

  const target = window as unknown as Record<string, unknown>;
  target.stores = stores;

  Object.entries(stores).forEach(([name, store]) => {
    target[name] = store;
  });
}
