'use client';
import { type ReactNode, createContext, useContext } from 'react';
import { type Permission, can } from './roles';
import type { Me } from './types';

const SessionContext = createContext<Me | null>(null);

/** Filled by the (studio) layout from a server-side /v1/auth/me call; screens read it with useSession(). */
export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  return <SessionContext.Provider value={me}>{children}</SessionContext.Provider>;
}

export function useSession(): Me & { can: (p: Permission) => boolean } {
  const me = useContext(SessionContext);
  if (!me) throw new Error('useSession() must be used inside the signed-in layout');
  return { ...me, can: (p) => can(me.workspace.role, p) };
}
