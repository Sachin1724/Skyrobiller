// The setup code the owner copies from the admin's Terminals page: "SKY1-" + base64url of {"email","password"}.
// Kept free of Electron and Supabase imports so scripts/setupCode.check.ts can load it under Node.

export function decodeSetupCode(code: string): { email: string; password: string } {
  const bad = () => new Error('Cloud billing: That setup code is not valid. Copy the whole code again from Terminals in the admin.');
  const c = code.trim();
  if (!c.startsWith('SKY1-')) throw bad();
  try {
    const b64 = c.slice(5).replace(/-/g, '+').replace(/_/g, '/');
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))));
    if (typeof v?.email !== 'string' || typeof v?.password !== 'string' || !v.email || !v.password) throw bad();
    return { email: v.email, password: v.password };
  } catch {
    throw bad();
  }
}
