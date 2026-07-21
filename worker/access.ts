function normalizedEmail(value: string | null | undefined): string | null {
  const email = value?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

/** Server-side super access. Missing or malformed configuration always fails closed. */
export function isSuperUser(
  email: string | null | undefined,
  emailVerified: boolean,
  configuredEmail: string | null | undefined,
): boolean {
  if (!emailVerified) return false;
  const userEmail = normalizedEmail(email);
  const superEmail = normalizedEmail(configuredEmail);
  return Boolean(userEmail && superEmail && userEmail === superEmail);
}
