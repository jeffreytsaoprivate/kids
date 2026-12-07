# PFC food data on Cloudflare

`update-foods.mjs --cloudflare` builds `public/` here from foods.js and uploads it with wrangler.
It is a static-files-only Worker: no code runs on Cloudflare, so requests are free and unlimited.

## One-time setup (about 10 minutes)
1. Make a free Cloudflare account at https://dash.cloudflare.com/sign-up.
2. Install Node.js 18 or newer if it isn't installed.
3. In the `food` folder: `npm install` (installs wrangler; firebase too).
4. `npx wrangler login` (opens the browser; allow access).
5. `npm run publish` (uploads the current foods.js). The first upload asks you to pick a workers.dev subdomain if you don't have one.
   At the end wrangler prints the address, e.g. `https://pfc-foods.<your-subdomain>.workers.dev`.
6. Open `<address>/manifest.json` in a browser to check it works.
7. Paste the address into `FOOD_API_URL` near the top of `foods_config.js`, and commit foods_config.js.

## Every quarter
`npm run quarterly` (USDA + Open Food Facts + restaurant menus, then upload). Then commit foods.js too, for the offline app.

## What gets uploaded
- `manifest.json`: current version, restaurant list, counts (browsers keep it 5 minutes; the app keeps it 6 hours).
- `v/<version>/s/<key>.json`: search pieces, all foods with a word starting with `<key>`.
- `v/<version>/usda.json`, `v/<version>/ff/<restaurant>.json`.
Files under `v/<version>/` never change, so they are cached for a year. The previous version is kept so open pages keep working.
