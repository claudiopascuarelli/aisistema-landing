// Cron diario de Vercel (ver vercel.json): una consulta mínima a Supabase para que
// el plan gratis no pause la base por inactividad (pausa a los 7 días sin uso).
// Deja una línea en los logs en cada corrida, también cuando anda bien, para poder
// confirmar que el cron se ejecuta.
export default async function handler(req, res) {
  const origen = req.headers['user-agent']?.includes('vercel-cron') ? 'cron' : 'manual';
  try {
    const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/leads?select=id&limit=1`, {
      headers: {
        apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      },
    });
    console.log(`[despertador] ${origen} supabase=${r.status}`);
    res.status(r.ok ? 200 : 502).json({ ok: r.ok, supabase: r.status });
  } catch (e) {
    console.error(`[despertador] ${origen} error: ${e.cause?.code || e.message}`);
    res.status(502).json({ ok: false, error: e.cause?.code || e.message });
  }
}
