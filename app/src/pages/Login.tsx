import { useState, type FormEvent } from "react";
import { db } from "../lib/supabase";
import { frenchError } from "../lib/errors";

export default function Login() {
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); if (busy) return;
    setBusy(true); setError(null);
    const { error } = await db.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setError(frenchError(error));
    setBusy(false);
  }
  return <main className="wrap narrow">
    <h1 className="title">Pointage</h1>
    <form className="card" onSubmit={submit}>
      <h2>Connexion</h2>
      <label htmlFor="email">Adresse e-mail</label>
      <input id="email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
      <label htmlFor="password">Mot de passe</label>
      <input id="password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
      {error && <div className="notice bad" role="alert">{error}</div>}
      <div className="actions"><button type="submit" disabled={busy}>{busy ? "Connexion…" : "Se connecter"}</button></div>
      <p className="muted">Les comptes sont créés par l'administrateur. Il n'y a pas d'inscription publique.</p>
    </form>
  </main>;
}
