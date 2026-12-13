// Probe: can this deployment reach the Koios preprod API? ?tx=a,b also reports confirmations.
export async function GET(req: Request): Promise<Response> {
  const t0 = Date.now();
  const tx = new URL(req.url).searchParams.get("tx");
  try {
    const r = tx
      ? await fetch("https://preprod.koios.rest/api/v1/tx_status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ _tx_hashes: tx.split(",") }),
          signal: AbortSignal.timeout(20_000),
        })
      : await fetch("https://preprod.koios.rest/api/v1/tip", { signal: AbortSignal.timeout(20_000) });
    return Response.json({ status: r.status, ms: Date.now() - t0, body: await r.json() });
  } catch (e) {
    return Response.json({ error: String(e), ms: Date.now() - t0 }, { status: 502 });
  }
}
