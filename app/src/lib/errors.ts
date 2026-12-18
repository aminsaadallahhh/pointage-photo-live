/** Turns Supabase/Postgres errors into short French messages. Server messages are already French. */
export function frenchError(e: unknown): string {
  const err = e as { message?: string; code?: string } | null;
  const msg = String(err?.message ?? e ?? "");
  if (/Invalid login credentials/i.test(msg)) return "E-mail ou mot de passe incorrect.";
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return "Connexion Internet indisponible.";
  if (/JWT expired|invalid JWT|refresh token/i.test(msg)) return "Votre session a expiré. Reconnectez-vous.";
  if (err?.code === "PT409" || err?.code === "40001") return msg || "Modifié par quelqu'un d'autre. Rechargez la page.";
  if (/row-level security|permission denied/i.test(msg)) return "Action non autorisée pour votre compte.";
  if (/duplicate key/i.test(msg)) return "Cet élément existe déjà.";
  return msg || "Une erreur est survenue.";
}
export const isNetworkError = (e: unknown) => /Failed to fetch|NetworkError|Load failed|network/i.test(String((e as Error)?.message ?? e));
