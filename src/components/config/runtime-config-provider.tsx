"use client";

import React, { useEffect, useState } from "react";
import { setServerLocalOnlyFlag } from "@/lib/config/local-only";

export interface RuntimeConfigProviderProps {
  serverLocalOnly: boolean;
  children: React.ReactNode;
}

/**
 * Hydrates runtime server environment flags (e.g., `LOCAL_ONLY=true` in prebuilt Docker containers)
 * synchronously before child gates render so `AppBootGate` and all UI components respect runtime
 * configuration without rebuilding the image.
 */
export function RuntimeConfigProvider({
  serverLocalOnly,
  children,
}: RuntimeConfigProviderProps) {
  useState(() => {
    setServerLocalOnlyFlag(serverLocalOnly, { silent: true });
    return null;
  });

  useEffect(() => {
    setServerLocalOnlyFlag(serverLocalOnly);
  }, [serverLocalOnly]);

  return <>{children}</>;
}
