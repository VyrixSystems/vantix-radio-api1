# Vantix Radio API Worker

A Cloudflare Worker that proxies selected AzuraCast endpoints from:

- Backend: https://broadcast.vyrixhosting.tech
- Public API: https://api.vantixradio.online

## Included endpoints

- `GET /api/nowplaying/vantix_radio`
- `GET /api/nowplaying/vantix_radio/art`
- `GET /api/station/vantix_radio/art/{artwork-id}`

Only these paths and GET, HEAD, and OPTIONS methods are accepted.

## Deploy using the Cloudflare Dashboard

1. Sign in at https://dash.cloudflare.com/
2. Open **Workers & Pages**.
3. Create a Worker named `vantix-radio-api`.
4. Choose **Edit code**.
5. Replace the starter code with the contents of `worker.js`.
6. Click **Deploy**.
7. Open the Worker settings and go to **Domains & Routes**.
8. Add **Custom Domain**: `api.vantixradio.online`.
9. Wait for Cloudflare to provision the hostname and TLS certificate.

Use a Worker Custom Domain, not a Worker Route on the root website domain. Do not change the DNS records used by your existing Cloudflare Pages website. Cloudflare will configure the Custom Domain's DNS record.

## Deploy using Wrangler (optional)

Install Wrangler and authenticate:

```bash
npm install -g wrangler
wrangler login
```

From this folder, deploy:

```bash
wrangler deploy
```

Then add `api.vantixradio.online` as a Custom Domain in the Cloudflare dashboard if it was not configured during deployment.

## Test

Open these after deployment:

- https://api.vantixradio.online/api/nowplaying/vantix_radio
- https://api.vantixradio.online/api/nowplaying/vantix_radio/art

To test the original individual artwork ID:

- https://api.vantixradio.online/api/station/vantix_radio/art/68d1be9c42395a917c183c03

If a URL returns an upstream 404, test the matching path directly on `https://broadcast.vyrixhosting.tech`. The proxy cannot fix an artwork ID or endpoint that AzuraCast itself does not serve.

## Frontend usage

Your existing frontend does not need to be modified to deploy this Worker. When you choose to connect it, use:

```js
const VANTIX_API = "https://api.vantixradio.online";

const NOW_PLAYING =
  `${VANTIX_API}/api/nowplaying/vantix_radio`;

const ARTWORK =
  `${VANTIX_API}/api/nowplaying/vantix_radio/art`;
```

## Configuration

To change the AzuraCast backend later, edit the `BACKEND` constant at the top of `worker.js`.

The Worker does not require npm packages or environment secrets.
