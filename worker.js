
const BACKEND = "https://broadcast.vyrixhosting.tech";

const ALLOWED_ORIGINS = new Set([
  "https://vantixradio.online",
  "https://www.vantixradio.online"
]);

const ARTWORK_CACHE_TTL = 86400;

let spotifyToken = null;
let spotifyTokenExpires = 0;

const ARTWORK_KEYS = new Set([
  "art",
  "artwork",
  "art_url",
  "artwork_url"
]);

// ---------------------------------------------
// ROUTING
// ---------------------------------------------

function isAllowedPath(path) {
  return (
    path === "/api/nowplaying_static/vantix_radio.json" ||
    path === "/api/nowplaying/vantix_radio" ||
    path === "/api/nowplaying/vantix_radio/art" ||
    path.startsWith("/api/station/vantix_radio/art/") ||
    path === "/api/artwork"
  );
}

// ---------------------------------------------
// CORS
// ---------------------------------------------

function corsHeaders(origin) {
  const headers = new Headers();

  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }

  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");

  return headers;
}

// ---------------------------------------------
// RESPONSES
// ---------------------------------------------

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

// ---------------------------------------------
// NORMALIZATION
// ---------------------------------------------

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, "")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------
// ARTWORK URL REWRITING
// ---------------------------------------------

function rewriteArtworkUrls(value, publicOrigin) {
  if (Array.isArray(value)) {
    return value.map(item =>
      rewriteArtworkUrls(item, publicOrigin)
    );
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  for (const [key, item] of Object.entries(value)) {
    if (
      ARTWORK_KEYS.has(key.toLowerCase()) &&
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

// =============================================
// LAST.FM
// =============================================

async function getLastFmArtwork(artist, title, env) {
  if (!env.LASTFM_API_KEY) return null;

  try {
    const url = new URL("https://ws.audioscrobbler.com/2.0/");

    url.searchParams.set("method", "track.getInfo");
    url.searchParams.set("api_key", env.LASTFM_API_KEY);
    url.searchParams.set("artist", artist);
    url.searchParams.set("track", title);
    url.searchParams.set("format", "json");
    url.searchParams.set("autocorrect", "1");

    const response = await fetch(url);

    if (!response.ok) return null;

    const data = await response.json();
    const images = data?.track?.album?.image || [];

    const image = [...images]
      .reverse()
      .find(item =>
        item?.["#text"] &&
        item["#text"].startsWith("https://")
      );

    if (!image) return null;

    return {
      url: image["#text"],
      source: "lastfm"
    };

  } catch (error) {
    console.error("Last.fm artwork error:", error);
    return null;
  }
}

// =============================================
// APPLE MUSIC / ITUNES
// =============================================

async function getAppleMusicArtwork(artist, title) {
  try {
    const url = new URL("https://itunes.apple.com/search");

    url.searchParams.set("term", `${artist} ${title}`);
    url.searchParams.set("entity", "song");
    url.searchParams.set("media", "music");
    url.searchParams.set("limit", "10");

    const response = await fetch(url, {
      headers: {
        Accept: "application/json"
      }
    });

    if (!response.ok) return null;

    const data = await response.json();
    const tracks = data.results || [];

    const wantedArtist = normalize(artist);
    const wantedTitle = normalize(title);

    const match = tracks.find(track => {
      return (
        normalize(track.trackName) === wantedTitle &&
        normalize(track.artistName) === wantedArtist
      );
    });

    if (!match?.artworkUrl100) return null;

    const artwork = match.artworkUrl100.replace(
      /\/\d+x\d+bb\./,
      "/1200x1200bb."
    );

    return {
      url: artwork,
      source: "apple_music",
      apple_music_url: match.trackViewUrl || null
    };

  } catch (error) {
    console.error("Apple Music artwork error:", error);
    return null;
  }
}

// =============================================
// SPOTIFY
// =============================================

async function getSpotifyToken(env) {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
    return null;
  }

  if (
    spotifyToken &&
    Date.now() < spotifyTokenExpires
  ) {
    return spotifyToken;
  }

  try {
    const credentials = btoa(
      `${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`
    );

    const response = await fetch(
      "https://accounts.spotify.com/api/token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: "grant_type=client_credentials"
      }
    );

    if (!response.ok) return null;

    const data = await response.json();

    spotifyToken = data.access_token;

    spotifyTokenExpires =
      Date.now() + ((data.expires_in || 3600) - 60) * 1000;

    return spotifyToken;

  } catch (error) {
    console.error("Spotify authentication error:", error);
    return null;
  }
}

async function getSpotifyArtwork(artist, title, env) {
  const token = await getSpotifyToken(env);

  if (!token) return null;

  try {
    const query = `track:"${title}" artist:"${artist}"`;

    const url = new URL("https://api.spotify.com/v1/search");

    url.searchParams.set("q", query);
    url.searchParams.set("type", "track");
    url.searchParams.set("limit", "5");

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    if (!response.ok) return null;

    const data = await response.json();
    const tracks = data?.tracks?.items || [];

    const wantedArtist = normalize(artist);
    const wantedTitle = normalize(title);

    const match = tracks.find(track => {
      const trackTitle = normalize(track.name);

      const trackArtists = track.artists
        .map(item => normalize(item.name));

      return (
        trackTitle === wantedTitle &&
        trackArtists.some(name =>
          name === wantedArtist ||
          name.includes(wantedArtist) ||
          wantedArtist.includes(name)
        )
      );
    });

    const album = match?.album;

    if (!album?.images?.length) return null;

    const image = [...album.images]
      .sort((a, b) => (b.width || 0) - (a.width || 0))[0];

    if (!image?.url) return null;

    return {
      url: image.url,
      source: "spotify",
      spotify_url: match.external_urls?.spotify || null
    };

  } catch (error) {
    console.error("Spotify artwork error:", error);
    return null;
  }
}

// =============================================
// YOUTUBE
// =============================================

async function getYouTubeArtwork(artist, title, env) {
  if (!env.YOUTUBE_API_KEY) return null;

  try {
    const url = new URL(
      "https://www.googleapis.com/youtube/v3/search"
    );

    url.searchParams.set("part", "snippet");
    url.searchParams.set("type", "video");
    url.searchParams.set("maxResults", "5");
    url.searchParams.set("q", `${artist} ${title} official audio`);
    url.searchParams.set("key", env.YOUTUBE_API_KEY);

    const response = await fetch(url);

    if (!response.ok) return null;

    const data = await response.json();

    const wantedArtist = normalize(artist);
    const wantedTitle = normalize(title);

    const match = (data.items || []).find(item => {
      const videoTitle = normalize(item.snippet?.title);

      return (
        videoTitle.includes(wantedTitle) &&
        videoTitle.includes(wantedArtist)
      );
    });

    if (!match) return null;

    const thumbnails = match.snippet.thumbnails || {};

    const image =
      thumbnails.maxres ||
      thumbnails.high ||
      thumbnails.medium ||
      thumbnails.default;

    if (!image?.url) return null;

    return {
      url: image.url,
      source: "youtube",
      youtube_url:
        `https://www.youtube.com/watch?v=${match.id.videoId}`
    };

  } catch (error) {
    console.error("YouTube artwork error:", error);
    return null;
  }
}

// =============================================
// ARTWORK RESOLVER + CACHE
// =============================================

async function resolveArtwork(artist, title, env) {
  artist = String(artist || "").trim();
  title = String(title || "").trim();

  if (!artist || !title) return null;

  const cacheKey = new URL(
    "https://artwork-cache.vyrix.internal/v2/" +
    encodeURIComponent(normalize(artist)) + "/" +
    encodeURIComponent(normalize(title))
  );

  const cacheRequest = new Request(cacheKey.toString());
  const cache = caches.default;

  try {
    const cached = await cache.match(cacheRequest);

    if (cached) {
      return await cached.json();
    }
  } catch (error) {
    console.error("Artwork cache read error:", error);
  }

  const [lastfm, appleMusic, spotify, youtube] =
    await Promise.all([
      getLastFmArtwork(artist, title, env),
      getAppleMusicArtwork(artist, title),
      getSpotifyArtwork(artist, title, env),
      getYouTubeArtwork(artist, title, env)
    ]);

  const result =
    lastfm ||
    appleMusic ||
    spotify ||
    youtube;

  if (result) {
    try {
      const cacheResponse = new Response(
        JSON.stringify(result),
        {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${ARTWORK_CACHE_TTL}`
          }
        }
      );

      await cache.put(cacheRequest, cacheResponse);

    } catch (error) {
      console.error("Artwork cache write error:", error);
    }
  }

  return result;
}

// =============================================
// AZURACAST JSON ENHANCEMENT
// =============================================

async function enhanceNowPlaying(data, env) {
  async function process(value) {
    if (Array.isArray(value)) {
      await Promise.all(value.map(process));
      return;
    }

    if (!value || typeof value !== "object") return;

    const artist = value.artist;
    const title = value.title;

    if (
      typeof artist === "string" &&
      typeof title === "string" &&
      artist.trim() &&
      title.trim()
    ) {
      const artwork = await resolveArtwork(
        artist,
        title,
        env
      );

      if (artwork?.url) {
        value.art = artwork.url;
        value.artwork = artwork.url;
        value.art_url = artwork.url;
        value.artwork_url = artwork.url;

        value.artwork_source = artwork.source;

        if (artwork.apple_music_url) {
          value.apple_music_url = artwork.apple_music_url;
        }

        if (artwork.spotify_url) {
          value.spotify_url = artwork.spotify_url;
        }

        if (artwork.youtube_url) {
          value.youtube_url = artwork.youtube_url;
        }
      }
    }

    await Promise.all(
      Object.values(value).map(process)
    );
  }

  await process(data);

  return data;
}

// =============================================
// DIRECT ARTWORK ENDPOINT
// =============================================

async function handleArtwork(url, env, cors) {
  const artist = url.searchParams.get("artist");
  const title = url.searchParams.get("title");

  if (!artist || !title) {
    return jsonResponse({
      success: false,
      error: "Artist and title are required"
    }, 400, Object.fromEntries(cors));
  }

  const artwork = await resolveArtwork(
    artist,
    title,
    env
  );

  return jsonResponse({
    success: true,
    artist,
    title,
    artwork: artwork?.url || null,
    source: artwork?.source || "azuracast_fallback",
    apple_music_url: artwork?.apple_music_url || null,
    spotify_url: artwork?.spotify_url || null,
    youtube_url: artwork?.youtube_url || null
  }, 200, Object.fromEntries(cors));
}

// =============================================
// MAIN WORKER
// =============================================

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");

    const cors = corsHeaders(origin);

    if (!isAllowedPath(url.pathname)) {
      return new Response("Not Found", {
        status: 404,
        headers: cors
      });
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: cors
      });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    try {
      if (url.pathname === "/api/artwork") {
        const response = await handleArtwork(url, env, cors);

        if (request.method === "HEAD") {
          return new Response(null, {
            status: response.status,
            headers: response.headers
          });
        }

        return response;
      }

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
        request.method !== "HEAD" &&
        upstream.ok
      ) {
        const data = await upstream.json();

        await enhanceNowPlaying(data, env);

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

      return jsonResponse({
        success: false,
        error: "Radio backend unavailable"
      }, 502, Object.fromEntries(cors));
    }
  }
};
