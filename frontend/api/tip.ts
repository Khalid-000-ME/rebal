// Probe: can this deployment reach the Koios preprod API?
export async function GET(): Promise<Response> {
  const t0 = Date.now();
  try {
    const r = await fetch("https://preprod.koios.rest/api/v1/tip", { signal: AbortSignal.timeout(20_000) });
    return Response.json({ status: r.status, ms: Date.now() - t0, body: await r.json() });
  } catch (e) {
    return Response.json({ error: String(e), ms: Date.now() - t0 }, { status: 502 });
  }
}
