/* Serves book covers from Cloudflare's cache, so readers don't wait on
   Open Library or Amazon. Only those two image hosts are allowed.
   GET /api/cover?u=<cover address> */
const HOSTS = new Set(["covers.openlibrary.org", "m.media-amazon.com"]);
const MONTH = 60 * 60 * 24 * 30;

export async function onRequestGet({ request }) {
  let url;
  try { url = new URL(new URL(request.url).searchParams.get("u")); } catch { return new Response("Bad address", { status: 400 }); }
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) return new Response("Not allowed", { status: 403 });

  const res = await fetch(url.href, { cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": MONTH, "400-599": 60 } } });
  const type = res.headers.get("Content-Type") || "";
  if (!res.ok || !type.startsWith("image/")) return new Response("No cover", { status: 404 });
  return new Response(res.body, {
    headers: { "Content-Type": type, "Cache-Control": `public, max-age=${MONTH}`, "X-Content-Type-Options": "nosniff" }
  });
}
