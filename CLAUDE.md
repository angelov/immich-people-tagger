# Notes for working on this project

Web app for browsing Immich photos and tagging faces. Setup and user-facing behaviour are in README.md. This file is for whoever changes the code.

## Layout

- `server.js`: Node 22 server, **no npm dependencies** (built-in `fetch`, `http`). It serves `public/`, keeps the API keys and passes requests to Immich. Routes are under `/api/u/<user>/...`, and any other path returns `index.html` so addresses like `/<user>/<album>/<photo>` work.
- `public/app.js`: the whole frontend in plain JS (no framework, no build step), split into commented sections: user picker, grid, viewer, people, face detection, picker, undo toast, box editing, add face, zoom.
- `Dockerfile`: a first stage downloads `@vladmandic/face-api` (pinned 1.7.15) and its SSD MobileNet model into `public/vendor/face-api`. They are not in git.
- `data/state.json` (volume `/data`): per-user `lastTagged`. Not in git.

## Build and run

```sh
docker compose up -d --build          # rebuild + restart (container: immich-people-tagger, port 8091)
docker exec immich-people-tagger node --check public/app.js   # syntax check (no node on the host)
docker logs immich-people-tagger
```

On a machine without Immich's Docker network, set `IMMICH_URL=http://<immich host>:2283` and remove the `networks:` parts from docker-compose.yml.

## Testing

- There is no browser on the Pi. Use the Playwright image for headless tests, with a phone viewport (`devices['Pixel 7']`). For example:
  `docker run --rm --network host -v $PWD:/w -w /w mcr.microsoft.com/playwright:v1.57.0-noble node test.mjs`
  (run `npm i playwright@1.57.0` inside it first, and keep test scripts outside the repo). Use CDP `Input.dispatchTouchEvent` for pinch and swipe.
- **Never create, change or delete faces in the real Immich while testing** unless the user explicitly agrees. In UI tests, log any non-GET request and treat it as a failure. Leave saving, undo and reassigning for the user to try.
- API checks: `curl localhost:8091/api/u/<user>/...`.

## Immich quirks (v3.4)

- `search/metadata` items have `duration` in **milliseconds (number)**, not `"H:MM:SS"`. A wrong assumption here once crashed the grid and silently skipped whole pages.
- `search/metadata` with `albumIds` of a shared album returns every member's assets and has no owner filter. Only the owner can add faces, so `assets()` keeps items whose `ownerId` matches `GET /api/users/me`, and reads on past pages that end up empty.
- `POST /api/faces` returns nothing. The new face id is found by comparing `GET /api/faces?id=<asset>` before and after.
- `DELETE /api/faces/<id>` needs a body `{force}`: `false` is a soft delete, `true` removes the face. Undo uses `true` and only for `sourceType: "manual"` faces. The server checks this, so ML faces are never deleted.
- `PUT /api/faces/<personId>` with body `{id: faceId}` reassigns a face.
- Face boxes are in the coordinates of `imageWidth`/`imageHeight` (the preview size). The app stores boxes as fractions and sends them scaled by the preview's natural size.
- The OpenAPI spec is at `<immich>/api/spec.json`. Check it before using a new endpoint.

## Rules

- API keys only in `.env` (git-ignored). Never put them in code, compose files, logs or the frontend: the browser must never receive a key.
- Keep the frontend lazy: thumbnails only when visible (IntersectionObserver), batches of 120, and the detector downloaded only when first needed.
- Phone first. Taps on overlays must not fall through: the picker opens on `click`, not `pointerup`, and ignores taps in its first 350 ms. Dragging boxes must not swipe or pan the photo.
- After a change: rebuild, syntax check, and test in the headless browser when the UI changed. Update README.md when behaviour or setup changes.
