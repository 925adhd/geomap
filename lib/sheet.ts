// Talks to the Google Sheet that stores scans and API usage, through the
// Apps Script web app in apps-script/Code.gs. Server-only: never import
// this into a "use client" file, since it sends SHEET_SECRET.

export async function sheet<T>(
  action: string,
  data: Record<string, unknown> = {}
): Promise<T> {
  const url = process.env.SHEET_URL;
  const secret = process.env.SHEET_SECRET;
  if (!url || !secret) {
    throw new Error(
      "Sheet env vars missing. Set SHEET_URL and SHEET_SECRET in .env.local."
    );
  }
  // text/plain keeps Apps Script from rejecting the request; the body is
  // still JSON. Apps Script answers with a redirect, which fetch follows.
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret, action, ...data }),
    redirect: "follow",
    cache: "no-store",
  });
  const text = await res.text();
  let json: T & { error?: string };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      `Sheet sent back something that isn't JSON (status ${res.status}). Check that the web app is deployed with access set to "Anyone".`
    );
  }
  if (json.error) throw new Error(`Sheet: ${json.error}`);
  return json;
}
