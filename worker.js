const BACKEND = "https://broadcast.vyrixhosting.tech";

const ALLOWED_ORIGINS = new Set([
  "https://vantixradio.online",
  "https://www.vantixradio.online",
  "https://radio-api.vyrixhosting.tech"
]);

const ARTWORK_CACHE_TTL = 86400;
const REQUEST_TIMEOUT = 8000;

let spotifyToken = null;
let spotifyTokenExpires = 0;

let soundcloudToken = null;
let soundcloudTokenExpires = 0;

const ARTWORK_KEYS = new Set([
  "art",
  "artwork",
  "art_url",
  "artwork_url"
]);

// =============================================
// PROVIDER CONFIGURATION
// =============================================

function isSoundCloudEnabled(env) {
  return Boolean(
    env.SOUNDCLOUD_CLIENT_ID &&
    env.SOUNDCLOUD_CLIENT_SECRET
  );
}

function isSpotifyEnabled(env) {
  return Boolean(
    env.SPOTIFY_CLIENT_ID &&
    env.SPOTIFY_CLIENT_SECRET
  );
}

// =============================================
// ROUTING
// =============================================

function isAllowedPath(path) {
  return (
    path === "/" ||
    path === "/health" ||
    path === "/api/status" ||
    path === "/api/nowplaying_static/vantix_radio.json" ||
    path === "/api/nowplaying/vantix_radio" ||
    path === "/api/nowplaying/vantix_radio/art" ||
    path.startsWith("/api/station/vantix_radio/art/") ||
    path === "/api/artwork"
  );
}

// =============================================
// CORS
// =============================================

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

// =============================================
// RESPONSES
// =============================================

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

function requestOptions(headers = {}) {
  return {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT)
  };
}

// =============================================
// NORMALIZATION
// =============================================

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, "")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function artistsMatch(first, second) {
  const a = normalize(first);
  const b = normalize(second);

  return Boolean(
    a &&
    b &&
    (
      a === b ||
      a.includes(b) ||
      b.includes(a)
    )
  );
}

// =============================================
// ARTWORK URL REWRITING
// =============================================

function rewriteArtworkUrls(value, publicOrigin) {
  if (Array.isArray(value)) {
    return value.map(item =>
      rewriteArtworkUrls(item, publicOrigin)
    );
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const backendHostname = new URL(BACKEND).hostname;

  for (const [key, item] of Object.entries(value)) {
    if (
      ARTWORK_KEYS.has(key.toLowerCase()) &&
      typeof item === "string" &&
      item.trim()
    ) {
      try {
        const parsed = new URL(item, BACKEND);

        if (
          parsed.hostname === backendHostname &&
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

    const response = await fetch(url, requestOptions());

    if (!response.ok) return null;

    const data = await response.json();
    const images = data?.track?.album?.image || [];

    const image = [...images]
      .reverse()
      .find(item =>
        item?.["#text"]?.startsWith("https://")
      );

    if (!image) return null;

    return {
      url: image["#text"],
      source: "lastfm"
    };

  } catch (error) {
    console.error("Last.fm error:", error);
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

    const response = await fetch(url, requestOptions({
      Accept: "application/json"
    }));

    if (!response.ok) return null;

    const data = await response.json();
    const tracks = data.results || [];

    const match = tracks.find(track =>
      normalize(track.trackName) === normalize(title) &&
      artistsMatch(track.artistName, artist)
    );

    if (!match?.artworkUrl100) return null;

    return {
      url: match.artworkUrl100.replace(
        /\/\d+x\d+bb\./,
        "/1200x1200bb."
      ),
      source: "apple_music",
      apple_music_url: match.trackViewUrl || null
    };

  } catch (error) {
    console.error("Apple Music error:", error);
    return null;
  }
}

// =============================================
// SPOTIFY AUTHENTICATION
// =============================================

async function getSpotifyToken(env) {
  if (!isSpotifyEnabled(env)) return null;

  if (spotifyToken && Date.now() < spotifyTokenExpires) {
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
        body: "grant_type=client_credentials",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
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

// =============================================
// SPOTIFY
// =============================================

async function getSpotifyArtwork(artist, title, env) {
  const token = await getSpotifyToken(env);

  if (!token) return null;

  try {
    const url = new URL("https://api.spotify.com/v1/search");

    url.searchParams.set(
      "q",
      `track:"${title}" artist:"${artist}"`
    );

    url.searchParams.set("type", "track");
    url.searchParams.set("limit", "10");

    const response = await fetch(url, requestOptions({
      Authorization: `Bearer ${token}`
    }));

    if (!response.ok) return null;

    const data = await response.json();

    const match = (data?.tracks?.items || []).find(track =>
      normalize(track.name) === normalize(title) &&
      track.artists.some(item =>
        artistsMatch(item.name, artist)
      )
    );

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
// YOUTUBE MUSIC
// =============================================

async function getYouTubeArtwork(artist, title, env) {
  if (!env.YOUTUBE_API_KEY) return null;

  try {
    const url = new URL(
      "https://www.googleapis.com/youtube/v3/search"
    );

    url.searchParams.set("part", "snippet");
    url.searchParams.set("type", "video");
    url.searchParams.set("maxResults", "10");
    url.searchParams.set("q", `${artist} ${title} official audio`);
    url.searchParams.set("key", env.YOUTUBE_API_KEY);

    const response = await fetch(url, requestOptions());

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

    if (!match?.id?.videoId) return null;

    const thumbnails = match.snippet.thumbnails || {};

    const image =
      thumbnails.maxres ||
      thumbnails.high ||
      thumbnails.medium ||
      thumbnails.default;

    if (!image?.url) return null;

    const videoId = match.id.videoId;

    return {
      url: image.url,
      source: "youtube_music",
      youtube_url: `https://www.youtube.com/watch?v=${videoId}`,
      youtube_music_url:
        `https://music.youtube.com/watch?v=${videoId}`
    };

  } catch (error) {
    console.error("YouTube Music error:", error);
    return null;
  }
}

// =============================================
// DEEZER
// =============================================

async function getDeezerArtwork(artist, title) {
  try {
    const url = new URL("https://api.deezer.com/search");

    url.searchParams.set("q", `artist:"${artist}" track:"${title}"`);
    url.searchParams.set("limit", "10");

    const response = await fetch(url, requestOptions());

    if (!response.ok) return null;

    const data = await response.json();

    const match = (data.data || []).find(track =>
      normalize(track.title) === normalize(title) &&
      artistsMatch(track.artist?.name, artist)
    );

    if (!match?.album) return null;

    const artwork =
      match.album.cover_xl ||
      match.album.cover_big ||
      match.album.cover_medium;

    if (!artwork) return null;

    return {
      url: artwork,
      source: "deezer",
      deezer_url: match.link || null
    };

  } catch (error) {
    console.error("Deezer error:", error);
    return null;
  }
}

// =============================================
// MUSICBRAINZ + COVER ART ARCHIVE
// =============================================

async function getMusicBrainzArtwork(artist, title) {
  try {
    const url = new URL(
      "https://musicbrainz.org/ws/2/release-group/"
    );

    url.searchParams.set(
      "query",
      `artist:"${artist}" AND release:"${title}"`
    );

    url.searchParams.set("fmt", "json");
    url.searchParams.set("limit", "5");

    const response = await fetch(url, requestOptions({
      Accept: "application/json",
      "User-Agent":
        "VantixRadioArtwork/1.0 (https://vantixradio.online)"
    }));

    if (!response.ok) return null;

    const data = await response.json();

    const wantedArtist = normalize(artist);
    const wantedTitle = normalize(title);

    const match = (data["release-groups"] || []).find(release => {
      const artists = (release["artist-credit"] || [])
        .map(item =>
          normalize(item.name || item.artist?.name || "")
        );

      return (
        normalize(release.title) === wantedTitle &&
        artists.some(name => name === wantedArtist)
      );
    });

    if (!match?.id) return null;

    const artworkUrl =
      `https://coverartarchive.org/release-group/${match.id}/front-1200`;

    const artworkResponse = await fetch(artworkUrl, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });

    if (!artworkResponse.ok) return null;

    const contentType =
      artworkResponse.headers.get("content-type") || "";

    if (!contentType.startsWith("image/")) return null;

    return {
      url: artworkResponse.url || artworkUrl,
      source: "musicbrainz"
    };

  } catch (error) {
    console.error("MusicBrainz error:", error);
    return null;
  }
}

// =============================================
// SOUNDCLOUD AUTHENTICATION
// =============================================

async function getSoundCloudToken(env) {
  // Completely disable SoundCloud if credentials are missing.
  if (!isSoundCloudEnabled(env)) {
    soundcloudToken = null;
    soundcloudTokenExpires = 0;
    return null;
  }

  if (
    soundcloudToken &&
    Date.now() < soundcloudTokenExpires
  ) {
    return soundcloudToken;
  }

  try {
    const credentials = btoa(
      `${env.SOUNDCLOUD_CLIENT_ID}:${env.SOUNDCLOUD_CLIENT_SECRET}`
    );

    const response = await fetch(
      "https://secure.soundcloud.com/oauth/token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${credentials}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: "grant_type=client_credentials",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
      }
    );

    if (!response.ok) return null;

    const data = await response.json();

    if (!data.access_token) return null;

    soundcloudToken = data.access_token;

    soundcloudTokenExpires =
      Date.now() + ((data.expires_in || 3600) - 60) * 1000;

    return soundcloudToken;

  } catch (error) {
    console.error("SoundCloud authentication error:", error);
    return null;
  }
}

// =============================================
// SOUNDCLOUD
// =============================================

async function getSoundCloudArtwork(artist, title, env) {
  // Do not even attempt a request when disabled.
  if (!isSoundCloudEnabled(env)) {
    return null;
  }

  const token = await getSoundCloudToken(env);

  if (!token) return null;

  try {
    const url = new URL("https://api.soundcloud.com/tracks");

    url.searchParams.set("q", `${artist} ${title}`);
    url.searchParams.set("limit", "10");

    const response = await fetch(url, requestOptions({
      Accept: "application/json",
      Authorization: `OAuth ${token}`
    }));

    if (!response.ok) return null;

    const data = await response.json();

    const match = (data || []).find(track =>
      normalize(track.title) === normalize(title) &&
      artistsMatch(track.user?.username, artist)
    );

    if (!match?.artwork_url) return null;

    return {
      url: match.artwork_url.replace(
        "-large.",
        "-t500x500."
      ),
      source: "soundcloud",
      soundcloud_url: match.permalink_url || null
    };

  } catch (error) {
    console.error("SoundCloud error:", error);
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
    "https://artwork-cache.vyrix.internal/v3/" +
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

  const providers = [
    () => getSpotifyArtwork(artist, title, env),
    () => getAppleMusicArtwork(artist, title),
    () => getDeezerArtwork(artist, title),
    () => getYouTubeArtwork(artist, title, env),
    () => getLastFmArtwork(artist, title, env),
    () => getMusicBrainzArtwork(artist, title)
  ];

  // Add SoundCloud only when both credentials are configured.
  if (isSoundCloudEnabled(env)) {
    providers.push(
      () => getSoundCloudArtwork(artist, title, env)
    );
  }

  // Run providers concurrently while retaining priority order.
  const results = await Promise.allSettled(
    providers.map(provider => provider())
  );

  let result = null;

  for (const item of results) {
    if (
      item.status === "fulfilled" &&
      item.value?.url
    ) {
      result = item.value;
      break;
    }
  }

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
      const artwork = await resolveArtwork(artist, title, env);

      if (artwork?.url) {
        value.art = artwork.url;
        value.artwork = artwork.url;
        value.art_url = artwork.url;
        value.artwork_url = artwork.url;

        value.artwork_source = artwork.source;

        for (const key of [
          "apple_music_url",
          "spotify_url",
          "youtube_url",
          "youtube_music_url",
          "deezer_url",
          "soundcloud_url"
        ]) {
          if (artwork[key]) {
            value[key] = artwork[key];
          }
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

  if (artist.length > 300 || title.length > 300) {
    return jsonResponse({
      success: false,
      error: "Artist or title is too long"
    }, 400, Object.fromEntries(cors));
  }

  const artwork = await resolveArtwork(artist, title, env);

  return jsonResponse({
    success: true,
    artist,
    title,
    artwork: artwork?.url || null,
    source: artwork?.source || "azuracast_fallback",
    apple_music_url: artwork?.apple_music_url || null,
    spotify_url: artwork?.spotify_url || null,
    youtube_url: artwork?.youtube_url || null,
    youtube_music_url: artwork?.youtube_music_url || null,
    deezer_url: artwork?.deezer_url || null,
    soundcloud_url: artwork?.soundcloud_url || null
  }, 200, Object.fromEntries(cors));
}

// =============================================
// HEALTH CHECK
// =============================================

function healthResponse(env) {
  return jsonResponse({
    success: true,
    service: "Vantix Radio API",
    status: "online",
    version: env.BUILD_COMMIT || "development",
    build_time: env.BUILD_TIME || null,
    timestamp: new Date().toISOString(),
    providers: {
      spotify: isSpotifyEnabled(env),
      apple_music: true,
      youtube_music: Boolean(env.YOUTUBE_API_KEY),
      deezer: true,
      lastfm: Boolean(env.LASTFM_API_KEY),
      musicbrainz: true,
      soundcloud: isSoundCloudEnabled(env)
    }
  });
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
      if (
        url.pathname === "/health" ||
        url.pathname === "/api/status"
      ) {
        const response = healthResponse(env);

        if (request.method === "HEAD") {
          return new Response(null, {
            status: response.status,
            headers: response.headers
          });
        }

        return response;
      }

      if (url.pathname === "/") {
        return new Response(
          "Vantix Radio API is online. Visit the service status page.",
          {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              ...Object.fromEntries(cors)
            }
          }
        );
      }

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
        redirect: "follow",
        signal: AbortSignal.timeout(15000)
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
