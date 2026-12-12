// The setup code the owner copies from the admin's Terminals page: "SKY2-" + base64url of {"u": backend address, "c": one-time code}.
// Kept free of Electron imports so scripts/setupCode.check.ts can load it under Node.

export function decodeSetupCode(code: string): { url: string; code: string } {
  const bad = () => new Error('Cloud billing: That setup code is not valid. Copy the whole code again from Terminals in the admin.');
  const c = code.trim();
  if (!c.startsWith('SKY2-')) throw bad();
  try {
    const b64 = c.slice(5).replace(/-/g, '+').replace(/_/g, '/');
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))));
    if (typeof v?.u !== 'string' || typeof v?.c !== 'string' || !v.u || !v.c) throw bad();
    return { url: v.u, code: v.c };
  } catch {
    throw bad();
  }
}
