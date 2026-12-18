import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { db } from "./supabase";
import type { Profile, Role, UserRole } from "./types";

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  roles: UserRole[];
  loading: boolean;
  error: string | null;
  has: (...r: Role[]) => boolean;
  isAdmin: boolean;
  isCompanyWide: boolean;   // admin, or HR without a department restriction
  isManager: boolean;       // sees other people (any scope)
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [roles, setRoles] = useState<UserRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (s: Session | null) => {
    setSession(s); setError(null);
    if (!s) { setProfile(null); setRoles([]); setLoading(false); return; }
    const [p, r] = await Promise.all([
      db.from("profiles").select("*").eq("id", s.user.id).maybeSingle(),
      db.from("user_roles").select("*").eq("user_id", s.user.id),
    ]);
    if (p.error || r.error) setError((p.error ?? r.error)!.message);
    else if (!p.data) setError("Profil introuvable pour ce compte. Contactez l'administrateur.");
    else if (!p.data.active) setError("Ce compte est désactivé.");
    setProfile(p.data ?? null); setRoles((r.data as UserRole[]) ?? []); setLoading(false);
  }, []);

  useEffect(() => {
    db.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = db.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_OUT") load(null);
      else if (event === "SIGNED_IN" && s?.user.id !== session?.user.id) load(s);
      else if (event === "TOKEN_REFRESHED") setSession(s);
    });
    return () => sub.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const value = useMemo<AuthState>(() => {
    const has = (...r: Role[]) => roles.some(x => r.includes(x.role));
    const isAdmin = has("super_admin", "admin");
    const isCompanyWide = isAdmin || roles.some(x => x.role === "hr_manager" && !x.department_id);
    return {
      session, profile, roles, loading, error, has, isAdmin, isCompanyWide,
      isManager: has("super_admin", "admin", "hr_manager", "site_manager", "team_leader"),
      reload: () => load(session),
      signOut: async () => { await db.auth.signOut(); await load(null); },
    };
  }, [session, profile, roles, loading, error, load]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
