/* Matchup picks for compare.html, stored apart from the library.
   GET  returns { picks }. Open to anyone, so the nightly backup needs no key. A
        key that is sent must still be right: compare.html checks it this way.
   Saving needs the admin key.
   POST { picks: [...] } merges by id, so a stale copy can never erase picks.
   POST { backup: true } copies the current library to a dated KV key. */
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
});

export async function onRequest({ request, env }) {
  const auth = request.headers.get("Authorization");
  const token = auth?.replace("Bearer ", "");
  const openRead = request.method === "GET" && auth === null;
  if (!openRead && (!env.ADMIN_KEY || token !== env.ADMIN_KEY)) return json({ error: "Unauthorized" }, 401);

  try {
    if (request.method === "GET") {
      return json((await env.BOOKS_KV.get("picks", { type: "json" })) || { picks: [] });
    }
    if (request.method === "POST") {
      const body = await request.json();
      if (body.backup) {
        const library = await env.BOOKS_KV.get("library");
        if (!library) return json({ error: "No library to back up" }, 500);
        const key = `library-backup-${new Date().toISOString()}`;
        await env.BOOKS_KV.put(key, library);
        return json({ success: true, key });
      }
      if (!Array.isArray(body.picks) || body.picks.some(p => !p || !p.i)) {
        return json({ error: "Bad picks" }, 400);
      }
      const stored = (await env.BOOKS_KV.get("picks", { type: "json" })) || { picks: [] };
      const merged = new Map(stored.picks.map(p => [p.i, p]));
      for (const p of body.picks) if (!merged.get(p.i)?.del) merged.set(p.i, p);
      const picks = [...merged.values()].sort((a, b) => a.t - b.t);
      await env.BOOKS_KV.put("picks", JSON.stringify({ picks }));
      return json({ success: true, count: picks.length });
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (error) {
    return json({ error: error.message }, 500);
  }
}
