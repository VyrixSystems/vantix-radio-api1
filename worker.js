
const BACKEND = "https://broadcast.vyrixhosting.tech";

const ALLOWED_ORIGINS = new Set([
  "https://vantixradio.online",
  "https://www.vantixradio.online"
]);

function isAllowedPath(path) {
  return (
    path === "/api/nowplaying_static/vantix_radio.json" ||
    path === "/api/nowplaying/vantix_radio" ||
    path === "/api/nowplaying/vantix_radio/art" ||
    path.startsWith("/api/station/vantix_radio/art/")
  );
}

function rewriteArtworkUrls(value, publicOrigin) {
  if (Array.isArray(value)) {
    return value.map(item =>
      rewriteArtworkUrls(item, publicOrigin)
    );
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const artworkKeys = new Set([
    "art",
    "artwork",
    "art_url",
    "artwork_url"
  ]);

  for (const [key, item] of Object.entries(value)) {
    if (
      artworkKeys.has(key.toLowerCase()) &&
      typeof item === "string" &&
      item.trim()
    ) {
      try {
        const parsed = new URL(item, BACKEND);

        if (
          parsed.hostname === new URL(BACKEND).hostname &&
          parsed.pathname.startsWith("/api/station/")
        ) {
          value[key] =
            `${publicOrigin}${parsed.pathname}${parsed.search}`;

          continue;
        }
      } catch (_) {}
    }

    value[key] = rewriteArtworkUrls(item, publicOrigin);
  }

  return value;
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
        status: 405
      });
    }

    const cors = new Headers();

    if (origin && ALLOWED_ORIGINS.has(origin)) {
      cors.set("Access-Control-Allow-Origin", origin);
      cors.set("Vary", "Origin");
    }

    if (request.method === "OPTIONS") {
      cors.set(
        "Access-Control-Allow-Methods",
        "GET, HEAD, OPTIONS"
      );

      cors.set(
        "Access-Control-Allow-Headers",
        "Content-Type"
      );

      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    try {
      const target = new URL(
        url.pathname + url.search,
        BACKEND
      );

      const upstream = await fetch(target.toString(), {
        method: request.method,
        headers: {
          Accept: request.headers.get("Accept") || "*/*"
        },
        redirect: "follow"
      });

      const contentType =
        upstream.headers.get("content-type") || "";

      const headers = new Headers(upstream.headers);

      headers.delete("Content-Length");
      headers.delete("Content-Encoding");
      headers.delete("ETag");

      if (
        contentType.includes("application/json") &&
        request.method !== "HEAD"
      ) {
        const data = await upstream.json();

        rewriteArtworkUrls(data, url.origin);

        headers.set(
          "Content-Type",
          "application/json; charset=utf-8"
        );

        headers.set("Cache-Control", "public, max-age=3");

        for (const [key, value] of cors) {
          headers.set(key, value);
        }

        return new Response(JSON.stringify(data), {
          status: upstream.status,
          headers
        });
      }

      headers.set(
        "Cache-Control",
        url.pathname.endsWith("/art")
          ? "public, max-age=15"
          : "public, max-age=86400"
      );

      for (const [key, value] of cors) {
        headers.set(key, value);
      }

      return new Response(
        request.method === "HEAD" ? null : upstream.body,
        {
          status: upstream.status,
          headers
        }
      );

    } catch (error) {
      console.error("Vantix API error:", error);

      return new Response(
        JSON.stringify({
          success: false,
          error: "Radio backend unavailable"
        }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
          }
        }
      );
    }
  }
};
