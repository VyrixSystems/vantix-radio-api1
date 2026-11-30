const BACKEND = "https://broadcast.vyrixhosting.tech";

const ALLOWED_ORIGINS = new Set([
  "https://vantixradio.online",
  "https://www.vantixradio.online"
]);

function isAllowedPath(path) {
  return (
    path === "/api/nowplaying/vantix_radio" ||
    path === "/api/nowplaying/vantix_radio/art" ||
    path.startsWith("/api/station/vantix_radio/art/")
  );
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    if (!isAllowedPath(url.pathname)) {
      return new Response("Not Found", { status: 404 });
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { "Allow": "GET, HEAD, OPTIONS" }
      });
    }

    const corsHeaders = new Headers();

    if (origin && ALLOWED_ORIGINS.has(origin)) {
      corsHeaders.set("Access-Control-Allow-Origin", origin);
      corsHeaders.set("Vary", "Origin");
    }

    if (request.method === "OPTIONS") {
      corsHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      corsHeaders.set("Access-Control-Allow-Headers", "Content-Type");

      return new Response(null, {
        status: 204,
        headers: corsHeaders
      });
    }

    try {
      const target = new URL(url.pathname + url.search, BACKEND);

      const upstream = await fetch(target.toString(), {
        method: request.method,
        headers: {
          "Accept": request.headers.get("Accept") || "*/*"
        },
        redirect: "follow"
      });

      const responseHeaders = new Headers(upstream.headers);

      // Short-lived caching: Now Playing updates frequently.
      responseHeaders.set(
        "Cache-Control",
        url.pathname.endsWith("/art")
          ? "public, max-age=60"
          : "public, max-age=5"
      );

      for (const [key, value] of corsHeaders) {
        responseHeaders.set(key, value);
      }

      return new Response(upstream.body, {
        status: upstream.status,
        headers: responseHeaders
      });
    } catch (error) {
      console.error("Vantix Radio API proxy error:", error);

      return new Response(
        JSON.stringify({
          success: false,
          error: "Radio backend unavailable"
        }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            ...Object.fromEntries(corsHeaders)
          }
        }
      );
    }
  }
};
