/**
 * A live model spends a paid API key. Allow it only for a person the
 * published host actually signed. A simulated local viewer and an API key
 * caller both fail this check, so a public visitor cannot spend the key.
 */
export function mayUseLiveModel(identity: {
  verified: boolean;
  kind?: string;
  token?: string;
}): boolean {
  return (
    identity.verified &&
    identity.kind === "person" &&
    typeof identity.token === "string" &&
    identity.token.length > 0
  );
}

/** A custom header blocks a cross-site form from starting a paid run. */
export function acceptsRunRequest(headers: { get(name: string): string | null }): boolean {
  if (headers.get("x-quorum-request") !== "1") return false;
  const site = headers.get("sec-fetch-site");
  return site !== "cross-site";
}
