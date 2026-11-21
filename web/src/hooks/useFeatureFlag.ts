/**
 * Feature flags read from the backend (GET /api/config/features).
 *
 * Kept on the backend instead of VITE_* so a flag can be flipped with an env
 * var + restart — no frontend rebuild (docs/113 网 3 / 回滚第 1 级).
 *
 * Fail-closed: any error, timeout or missing field -> false.
 * A module-level cache means every consumer shares one request per page load.
 */
import { useEffect, useState } from 'react';
import { api } from '@/api/client';

export interface FeatureFlags {
  roomV2: boolean;
}

const DEFAULT_FLAGS: FeatureFlags = { roomV2: false };

let cached: FeatureFlags | null = null;
let pending: Promise<FeatureFlags> | null = null;

function readOverride(): FeatureFlags | null {
  // Local-dev escape hatch only; never written by production logic.
  try {
    const raw = localStorage.getItem('room-v2-override');
    if (raw === 'on') return { roomV2: true };
    if (raw === 'off') return { roomV2: false };
  } catch {
    /* localStorage may be unavailable */
  }
  return null;
}

function loadFlags(): Promise<FeatureFlags> {
  const override = readOverride();
  if (override) return Promise.resolve(override);
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;
  pending = api
    .get<Partial<FeatureFlags>>('/api/config/features')
    .then((data) => {
      cached = { roomV2: data?.roomV2 === true };
      return cached;
    })
    .catch(() => {
      cached = { ...DEFAULT_FLAGS };
      return cached;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Subscribe to a single feature flag. Defaults to false until resolved. */
export function useFeatureFlag<K extends keyof FeatureFlags>(key: K): boolean {
  const [value, setValue] = useState<boolean>(false);

  useEffect(() => {
    let alive = true;
    loadFlags().then((flags) => {
      if (alive) setValue(flags[key] === true);
    });
    return () => {
      alive = false;
    };
  }, [key]);

  return value;
}

/** Subscribe to all flags (convenient when several are needed at once). */
export function useFeatureFlags(): FeatureFlags {
  const [flags, setFlags] = useState<FeatureFlags>(DEFAULT_FLAGS);

  useEffect(() => {
    let alive = true;
    loadFlags().then((f) => {
      if (alive) setFlags(f);
    });
    return () => {
      alive = false;
    };
  }, []);

  return flags;
}
