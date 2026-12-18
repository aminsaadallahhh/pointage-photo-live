import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { STATUS, flagLabel } from "../lib/labels";
import type { DayStatus } from "../lib/types";
import { fmtMonth, shiftMonth } from "../lib/format";
import { frenchError } from "../lib/errors";

// ---------------------------------------------------------------- toast
type Toast = { id: number; text: string; tone: "ok" | "bad" };
const ToastCtx = createContext<(text: string, tone?: "ok" | "bad") => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    const id = Date.now() + Math.random();
    setItems(x => [...x.slice(-2), { id, text, tone }]); // at most 3 on screen
    setTimeout(() => setItems(x => x.filter(t => t.id !== id)), tone === "bad" ? 7000 : 4000);
  }, []);
  return <ToastCtx.Provider value={push}>{children}
    <div className="toasts" role="status" aria-live="polite">{items.map(t => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}</div>
  </ToastCtx.Provider>;
}
export const useToast = () => useContext(ToastCtx);
/** Runs an action, shows success or the French error, returns whether it worked. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn: () => Promise<unknown>, ok?: string) => {
    if (busy) return false;
    setBusy(true);
    try { await fn(); if (ok) toast(ok); return true; }
    catch (e) { toast(frenchError(e), "bad"); return false; }
    finally { setBusy(false); }
  }, [busy, toast]);
  return { busy, run };
}

// ---------------------------------------------------------------- data loading
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const my = ++seq.current; setLoading(true); setError(null);
    try { const d = await fn(); if (my === seq.current) setData(d); }
    catch (e) { if (my === seq.current) setError(frenchError(e)); }
    finally { if (my === seq.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload };
}
export function Loading({ label = "Chargement…" }: { label?: string }) { return <p className="muted" aria-busy="true">{label}</p>; }
export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  return <div className="notice bad" role="alert">{error} {retry && <button className="link" onClick={retry}>Réessayer</button>}</div>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="empty">{children}</p>; }
export function Async<T>({ state, children }: { state: { data: T | null; error: string | null; loading: boolean; reload: () => void }; children: (d: T) => ReactNode }) {
  if (state.error) return <ErrorBox error={state.error} retry={state.reload} />;
  if (state.data == null) return <Loading />;
  return <>{children(state.data)}</>;
}

// ---------------------------------------------------------------- small pieces
export function StatusBadge({ status }: { status: DayStatus }) {
  const s = STATUS[status] ?? { label: status, tone: "muted" };
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}
export function Flags({ flags }: { flags: string[] }) {
  if (!flags?.length) return null;
  return <span className="flags">{flags.map(f => <span key={f} className="badge warn small">{flagLabel(f)}</span>)}</span>;
}
export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: string }) {
  return <div className={`stat ${tone ?? ""}`}><div className="stat-value">{value}</div><div className="stat-label">{label}</div>{hint && <div className="stat-hint">{hint}</div>}</div>;
}
export function MonthNav({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return <div className="monthnav">
    <button className="ghost" aria-label="Mois précédent" onClick={() => onChange(shiftMonth(month, -1))}>‹</button>
    <strong>{fmtMonth(month)}</strong>
    <button className="ghost" aria-label="Mois suivant" onClick={() => onChange(shiftMonth(month, 1))}>›</button>
  </div>;
}

/** Accessible modal built on <dialog>. */
export function Modal({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return <dialog ref={ref} onClose={onClose} aria-labelledby="modal-title">
    <div className="modal-head"><h2 id="modal-title">{title}</h2><button className="ghost" aria-label="Fermer" onClick={onClose}>✕</button></div>
    {open && children}
  </dialog>;
}

/** In-page confirmation instead of the browser's confirm(). */
export function useConfirm() {
  const [state, setState] = useState<{ text: string; resolve: (v: boolean) => void } | null>(null);
  const ask = (text: string) => new Promise<boolean>(resolve => setState({ text, resolve }));
  const close = (v: boolean) => { state?.resolve(v); setState(null); };
  const node = <Modal title="Confirmation" open={!!state} onClose={() => close(false)}>
    <p>{state?.text}</p>
    <div className="actions"><button onClick={() => close(true)} autoFocus>Confirmer</button><button className="secondary" onClick={() => close(false)}>Annuler</button></div>
  </Modal>;
  return { ask, node };
}
