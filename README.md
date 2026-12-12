# Immich People Tagger

> [!CAUTION]
> This project is entirely vibe coded. Claude, an AI assistant, wrote all of the code, and none of it was written or reviewed line by line by hand. The app changes face tags in your Immich library, so use it at your own risk.
>
> The app does the job I need it for. I will update it only when I need something new myself. Please do not open issues or pull requests, because they will not be reviewed. If you want to change the app, feel free to fork it and make the changes there.

A small web app for browsing [Immich](https://immich.app) photos on a phone or a computer and tagging people in them. It runs in Docker next to Immich.

- **Pick a user** on the first screen. Each user has their own Immich API key.
- **Choose what to browse:** *New since last tag*, *All photos*, *Not in any album*, or any album the user owns or that is shared with them. Only the user's own photos are listed, because Immich lets only a photo's owner add faces; in a shared album the other members' photos are left out (the count next to the album name still includes them).
- **Grid of thumbnails** grouped by month, with a label where each day starts, *oldest first* by default (the button in the top bar switches to newest first). Photos load in batches of 120 as you scroll, and a thumbnail is fetched only when it comes into view.
- **Photo viewer:** swipe or use the arrow keys to move between photos, swipe down or press back to close. Pinch or double-tap to zoom (only the photo zooms, not the page). The date and file name at the bottom link to the photo in Immich.
- **People tagged in Immich** show as white boxes with names. Tap a box to move that face to another person (with Undo).
- **Face detection in the browser** (on by default) marks faces Immich has not tagged yet with dashed yellow boxes. A note says how many faces were found and how many were already tagged.
- **+ Add face** puts a box on the photo by hand, in the middle of what is visible (works while zoomed).
- **Yellow boxes can be moved and resized.** Tap one to choose who it is from a list sorted by how many photos each person is in. The tag is saved to Immich, and an Undo button appears for 10 seconds.
- **New since last tag:** the app remembers, per user, the newest photo that user has tagged. This view lists only the photos taken after it, so you can come back later and go through the new photos only.
- The page address follows what you look at (`/<user>/<album>/<photo>`), so a refresh or a bookmark opens the same photo.

## Screenshots

<p>
  <img src="docs/screenshots/1-users.png" width="200" alt="User picker">
  <img src="docs/screenshots/2-grid.png" width="200" alt="Photo grid grouped by month and day">
  <img src="docs/screenshots/3-viewer.png" width="200" alt="Photo viewer with tagged faces in white and a detected face in yellow">
  <img src="docs/screenshots/4-picker.png" width="200" alt="Who is this? list of people">
</p>

User picker, photo grid, photo viewer with tagged (white) and detected (yellow) faces, and the "Who is this?" list. The photos and names are made up for these screenshots.

## Requirements

- Docker with the Compose plugin.
- A running Immich server (built and tested with Immich v3.4).
- An Immich API key for each user.

## Setup

1. **Create an API key for each user.** In Immich, sign in as the user, open *Account Settings → API Keys → New API Key* and copy the key. The app needs to read assets, albums, people and faces, and to create, change and delete faces. A key with all permissions works.

2. **Create `.env`** from the example and fill it in:

   ```sh
   cp .env.example .env
   chmod 600 .env
   nano .env
   ```

   | Variable | Meaning |
   |---|---|
   | `IMMICH_KEY_<NAME>` | One line per user, as many users as you like (at least one). `<NAME>` can be any name: it becomes the user's button on the first screen (`IMMICH_KEY_ALICE` → "Alice") and the start of the page address (`/alice/...`). |
   | `IMMICH_URL` | How the **container** reaches Immich. With the shared Docker network below: `http://immich_server:2283`. Without it, use the host's address, such as `http://192.168.1.10:2283`. |
   | `IMMICH_PUBLIC_URL` | How a **browser** reaches Immich, for the "open in Immich" links. Optional: without it, port 2283 on the address the app was opened from is used. |

3. **Check the Docker network.** `docker-compose.yml` joins the network Immich runs on (`immich_default`), so the app can reach Immich by its container name. If your Immich network has another name, see `docker network ls` and change `name:` at the bottom of `docker-compose.yml`. If you would rather not share the network, delete the `networks:` parts and set `IMMICH_URL` to the host address.

4. **Start it:**

   ```sh
   mkdir -p data
   docker compose up -d --build
   ```

   Open `http://<this machine's address>:8091`, for example `http://192.168.1.10:8091`. To use another port, change `"8091:3000"` in `docker-compose.yml`.

5. **Check that it works:** `docker logs immich-people-tagger` should say `listening on 3000, immich=..., users=...` and list your users.

## Day-to-day

| Task | Command |
|---|---|
| Apply changes to the code or `.env` | `docker compose up -d --build` |
| Restart | `docker restart immich-people-tagger` |
| See the logs | `docker logs -f immich-people-tagger` |
| Stop | `docker compose down` |

**Adding a user:** add an `IMMICH_KEY_<NAME>=...` line to `.env`, then run `docker compose up -d`.

**Reset "New since last tag"** for one user: remove that user's entry from `data/state.json` (or delete the whole file to reset everyone), then restart the container.

## Files

| Path | What it is |
|---|---|
| `server.js` | Node server (no dependencies). It serves the page and passes requests to Immich with the user's API key, so the keys never reach the browser. |
| `public/` | The web page: `index.html`, `app.js`, `app.css`. |
| `Dockerfile` | Builds the image. It also downloads the face detector ([face-api](https://github.com/vladmandic/face-api), SSD MobileNet model, about 7 MB) and serves it from the app. The browser downloads it from the app the first time a photo is opened, not from the internet. |
| `docker-compose.yml` | Port, `.env`, the `data/` volume and the Immich network. |
| `.env` | API keys and addresses. **Private: do not share or commit it.** |
| `data/state.json` | Per-user app data: the newest tagged photo of each user. |
| `docs/screenshots/` | Screenshots for this README, taken with made-up photos and names. |

## How tags are saved

- **Tagging a yellow box** creates a face in Immich (`POST /api/faces`) for the chosen person, with the box as drawn. Immich marks it as a manual face.
- **Undo** deletes that face again completely. The server only deletes manual faces, so faces found by Immich's own recognition can never be removed through this app.
- **Changing the person on a white box** reassigns the face in Immich (`PUT /api/faces/<person>`). Undo moves it back. If that face was the person's thumbnail, Immich picks a new thumbnail, and Undo does not restore the old one.
- Undoing a tag does not move *New since last tag* back.

## Security

There is no login. Anyone who can open the app can browse every configured user's photos and change tags with their keys. Keep it on your home network. Do not expose it through a tunnel or a reverse proxy without putting authentication in front of it.

## Troubleshooting

- **The first screen shows no users:** `.env` has no `IMMICH_KEY_...` lines, or the container was not restarted after changing them.
- **"Could not load albums" / 502 errors:** the container cannot reach Immich. Check `IMMICH_URL` and the network name, then look at `docker logs immich-people-tagger`.
- **"Could not save tag":** the message shows Immich's reason.
- **Face detection says "Detection failed":** the browser could not load the detector. Rebuild the image (`docker compose up -d --build`) and reload the page.

---

An independent tool for Immich. Not affiliated with or endorsed by the Immich team or FUTO.
