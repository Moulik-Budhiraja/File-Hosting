# fs file hosting

A small file-hosting service for humans, scripts, and agents. It consists of an
HTTP server backed by SQLite and filesystem object storage, plus the `fs` CLI.
Public files have short links; private files require the shared bearer token.

The production checkout lives at `~/hosting/file-hosting` and is released from
the Git commit currently checked out there.

## Layout and storage

- `server/` contains the HTTP server and browser preview.
- `cli/` contains the `fs` command-line client.
- `skills/fs/SKILL.md` teaches agents how to use the finished CLI.
- `runtime/files/` is bind-mounted at `/data/files` for uploaded objects and
  temporary upload parts.
- `runtime/sqlite/` is bind-mounted at `/data/sqlite` for `files.db` and its
  SQLite WAL/shared-memory files.
- SQLite stores file metadata, tags, visibility, hashes, object locations, and
  durable image-derivative jobs; file bytes are not stored in the database.
- Stored image derivatives live under the namespaced sibling layout
  `.image-derivatives/{id}/image-derivatives-v1/{attempt}/{profile}.webp` on the same
  storage volume. Originals remain byte-identical at their existing paths.

Uploads and downloads are streamed. Incoming files are written to temporary
storage, hashed, and atomically moved into object storage only after a complete
upload.

Raster image, video, and PDF uploads add only a bounded database outbox row
after original finalization. Frame and page extraction, decode, orientation,
resize, and encoding run in the separate `image-derivative-worker`; upload
acknowledgement never waits for that work.
Pending, retrying, or terminally failed derivatives do not affect the healthy
original. The worker atomically claims leased jobs, retries with bounded
exponential backoff, reclaims expired leases after crashes, and processes one
job at a time. It also enqueues at most four low-priority legacy backfill jobs
per minute. Old images come first; videos and PDFs use the slots that are left,
with at most two of their backfill jobs unfinished at any time. Backfill is
automatic but never runs in the web server process.

With the stored copies the worker records the picture's average colour and, for
a video, its length. When the queue is empty it reads the same for files that
don't have them yet, 25 at a time: files from before these were recorded, sound
files, and videos too large for a stored copy. The colour comes from the stored
thumbnail and the length from the original's own header (MP4, QuickTime, WebM,
MP3, and WAV), so nothing is rendered. When the header of a new video doesn't
give the whole length, the worker uses the one FFprobe measured while taking its
still. A file that can't be read is tried five times, ten minutes apart, and
then left without. All of this is kept in the `file_media` table, which versions
from before it ignore.

## Configuration

Copy the example and replace `FS_TOKEN` with a long random secret:

```sh
cp .env.example .env
```

The server accepts the following environment variables:

| Variable              | Default in Compose           | Purpose                                                |
| --------------------- | ---------------------------- | ------------------------------------------------------ |
| `FS_TOKEN`            | required                     | Shared bearer token for authenticated operations       |
| `DATABASE_URL`        | `file:/data/sqlite/files.db` | SQLite connection URL                                  |
| `FS_STORAGE_DIR`      | `/data/files`                | Object-storage directory                               |
| `FS_PUBLIC_URL`       | `https://files.moulik.dev`   | Base URL placed in API responses                       |
| `FS_MAX_UPLOAD_BYTES` | `10737418240`                | Server upload limit (10 GiB)                           |
| `FS_MIN_FREE_BYTES`   | `1073741824`                 | Free space reserved before accepting an upload (1 GiB) |
| `FS_PORT`             | `37641`                      | Loopback-only host port for local diagnostics          |

The token is sent as `Authorization: Bearer <token>`. Do not put it in URLs,
commit it, or include it in logs.

## Run with Docker

```sh
install -d -m 700 -o 1001 -g 1001 runtime/files runtime/sqlite
chmod 600 .env
docker compose up --build -d
docker compose ps
docker compose exec -T server node -e \
  "fetch('http://127.0.0.1:3000/healthz').then(async r => { console.log(await r.text()); process.exit(r.ok ? 0 : 1) })"
```

Follow logs or stop the service with:

```sh
docker compose logs -f server
docker compose down
```

`docker compose down` preserves both bind-mounted runtime directories. The app
publishes container port 3000 only as loopback port 37641, leaving host port
3000 free. It also joins Nginx Proxy Manager's external `nginx-proxy_default`
network under the alias `file-hosting-server`, where NPM reaches the container
directly on port 3000.

Compose also runs `image-derivative-worker` against the same database and file
mounts. `docker compose stop` gives it 90 seconds to finish its current bounded
job and close the database; interrupted leases are recovered automatically.

## Local development and tests

Server development uses Node.js and npm:

```sh
cd server
npm install
cp .env.example .env
npm run dev
```

Run the canonical release gate from the project root:

```sh
./scripts/release-check.sh
```

It installs locked server and CLI dependencies, runs formatting, lint, typechecks,
full tests, package/runtime assertions, compiled and extracted-standalone semantic
checks, frozen-design checks, production and development dependency audits, root
E2E and Compose checks, and a guarded local rich-link visual probe. It also runs
the real Docker Compose image when Docker is available; CI sets
`REQUIRE_DOCKER=1`, so container execution cannot be waived there.

The end-to-end suite starts real compiled server and CLI processes against
temporary SQLite and object storage, tests a restart, and removes its state.
See `tests/README.md` for details and `cli/README.md` for CLI installation and
usage.

Preview extraction and rasterization use fixed concurrency/queue limits and bounded
input, output, memory, and wall-clock budgets. The extraction deadline starts when
work is enqueued; trusted strategies receive the absolute `deadlineAt` and must
propagate it to subprocesses. If a strategy misses that deadline, the request fails
closed but its slot remains occupied until the strategy settles, so timed-out work
cannot escape pool accounting.

Generated social-card rendering runs in a bounded child process. Node's permission
model limits worker reads to declared worker/module/input paths and writes to the
isolated font cache; the environment excludes application credentials. Network and
process containment come from the platform sandbox: Darwin sandbox profiles deny
network access and disallowed forks, while Linux production requires `/usr/bin/bwrap`
with no network, `/data`, or process metadata, a read-only application mount, and
writable `/tmp` only.
The server and worker run as non-root users with all Docker capabilities
dropped and privilege escalation disabled. The image strips all setuid and
setgid bits. Bubblewrap uses unprivileged user namespaces, which the host
must support. Docker's outer AppArmor and seccomp profiles are disabled so
Bubblewrap can create its namespaces and mount the read-only application.
Sandbox startup failure is fail-closed. Native media tools receive a private, mode-0600 snapshot
path inside that restricted filesystem, fixed arguments, and
FFmpeg's `file,pipe` protocol whitelist; its executable must match a tracked SHA-256
for macOS arm64/x64, Linux arm64/x64, or Windows x64 before startup. Snapshots are
checksum-bound before and after derivation and are removed at settlement. Public
sources larger than the bounded parser limit use a deterministic metadata-only card
from the upload-time digest, filename, and size instead of rereading the complete
object inside the preview deadline.

Explicitly trusted test harnesses may opt out to exercise ordinary
launcher/child/grandchild process-group cleanup. On other non-production POSIX
hosts, deadline and output-limit handling kills the live launcher's process group,
but the server does not claim containment for a descendant that deliberately
creates a new session. The server never signals a stored process-group number after
the launcher exit event, avoiding stale-PGID reuse signalling. Every platform has a
hard promise-settlement bound and destroys inherited pipes before releasing pool
accounting. Windows uses the native `taskkill /T /F` tree operation before releasing
accounting, and its release check exercises a real worker/child deadline. Extracted
standalone tests exercise the production renderer path.

## API overview

Authenticated API requests use the bearer token. Public preview and raw links
need no token; private entries require authentication and otherwise behave as
not found.

| Method and route          | Purpose                                    |
| ------------------------- | ------------------------------------------ |
| `GET /healthz`            | Health check                               |
| `POST /api/files`         | Stream a new upload with metadata and tags |
| `GET /api/files`          | List or search entries                     |
| `GET /api/files/{id}`     | Read one entry's metadata                  |
| `GET /api/library`        | List every entry in one compact answer     |
| `GET /api/tags`           | Count entries and bytes, in all and by tag |
| `PATCH /api/files/{id}`   | Change tags or visibility                  |
| `DELETE /api/files/{id}`  | Delete an entry and its stored object      |
| `GET /{id}`               | Browser metadata and safe preview page     |
| `GET /raw/{id}`           | Raw file bytes                             |
| `GET /raw/{id}/thumbnail` | Stored 320px-max thumbnail WebP            |
| `GET /raw/{id}/small`     | Stored 768px-max small WebP                |
| `GET /raw/{id}/standard`  | Stored 1920px-max standard WebP            |

`GET /api/files` returns entries newest first, 100 at a time unless `limit` asks
for up to 500, with a `next_cursor`. Narrow it with `q` (name or tag), `name`,
`tag` (repeat it to require several), `untagged=true`, `kind` (`image`, `video`,
or `other`), `visibility`, `archive`, and `owner=me`. Each entry carries
`stored_image`, the pixel size and `version` of its largest stored WebP; `color`,
the average colour of that picture as `#rrggbb`; and `duration`, the length of a
video or sound in seconds. Each is `null` when there is none or it isn't known
yet. Reading one entry adds `dimensions`, the pixel size of the original image.

`GET /api/library` returns everything the caller may list, newest first, or with
`owner=me` everything they own. Each field is a list with one value per file, and
tags, types, and owners are given as positions in lists of their own, so two
thousand files take about 60 kB compressed. `created` and `updated` are
milliseconds since 1970, `color` is a number, and `duration` is in milliseconds,
with -1 for unknown. The answer has an `ETag`, and `If-None-Match` gets a `304`
until something in it changes. With more than 20,000 files it is
`{"v":1,"complete":false}`.

HTML and SVG content is shown as escaped source on the preview page rather than
executed. Other unsupported preview types are presented as downloads.

`GET /{id}?before={id}` compares two pictures: with a line that moves between
them when they have the same shape, or next to each other when they are equally
wide and one is taller. Any other second file, and one the visitor may not open,
is left out without a word, and the page shows the first picture alone.

## Stored image derivative contract

`image-derivatives-v1` is the single versioned profile source. Thumbnail is
WebP at quality 78 and maximum width 320px (256 KiB cap); small is WebP at
quality 82 and maximum width exactly 768px (1 MiB cap); standard starts at WebP
quality 88 and maximum width 1920px with a hard 2 MiB encoded cap. Standard uses
a deterministic bounded quality ladder followed by bounded dimension reduction.
No profile upscales. The inputs are raster images, videos, and PDFs; SVG and
HTML never enter the pipeline. Processing uses the first animation frame,
applies orientation, converts to sRGB, and strips EXIF, GPS, XMP, comments, ICC,
and other metadata. A request for the standard copy of an animated PNG is sent
on to the original.

A video or PDF is encoded from a still extracted in the link preview's sandbox:
a whole video frame from up to a second in, fitted within 1600x1600, or the
first PDF page, fitted within 1200x1200. A video or PDF over 25 MiB fails on its
first attempt, and one with no readable frame or page after five. A failed job
stays failed across restarts and backfill passes. TypeScript files stored under
the video type that shares their `.ts` ending get their type corrected instead.

Derivative GET/HEAD and range responses read only committed stored bytes; they
never render on demand. They first repeat the original route's current identity,
visibility, and ownership check, use the same indistinguishable unavailable
response, and are `no-store` with one exception. A signed-in browser that asks
for a stored copy or its original with `?v=` and the current `version` may keep
the answer for a year (`private, max-age=31536000, immutable`). The version
changes when the stored copies are made again, and with it the address. Any other
`v`, a request that isn't signed in, one with a token, an error, and a redirect
are `no-store`.

An answer that a browser may keep, `/api/library` included, also carries
`Vary: Cookie`. Once the browser's cookies have changed it asks again, and gets a
`304` if the person now signed in may see the file. The next person to use the
browser is refused, whether the last one signed out or their session ran out. A
tab in Chromium can still show what it has in memory for up to a minute.

The answer to signing out also carries `Clear-Site-Data: "cache"`, which has
Chromium and Firefox delete what they kept. WebKit ignores that header. It also
goes with any other answer that ends the browser's own session, with a sign-in
that replaces someone else's session, and with the `401` that tells a browser its
session was revoked.

Changing public content to private revokes route access immediately, though a
browser that already keeps a picture can still show it until its cookies change.
Deleting an original cascades job/artifact metadata and removes its derivative
namespace.
Malformed, unsupported, oversized, bomb-like, timed-out, or over-cap inputs
leave the original available and move only the derivative job through retry or
terminal-failure state. Operators may safely requeue a terminal job through the
repository operation after correcting its source or runtime cause.

## CLI

Install the CLI globally:

```sh
npm install --global @moulikbudhiraja/fs-cli
```

The primary forms are:

```text
fs auth ...        save/check/delete the token in the OS credential store
fs <path>          upload shorthand
fs up ...          explicit upload
fs down ...        download
fs list ...        list
fs find ...        search by name and/or tag
fs info ...        inspect metadata and URLs
fs tag ...         manage tags
fs visibility ...  change public/private visibility
fs rm ...          delete
```

Run `fs auth set` once to save the token in macOS Keychain, Windows Credential
Manager, or a Secret Service-compatible Linux keyring. Later human and agent
invocations authenticate automatically; `FS_TOKEN` remains an explicit
override for CI and headless environments.

The CLI supports shell globs and its own quoted glob expansion for uploads, with
`-r` required for directories (each directory becomes one `.tar.gz` object).
Machine use is supported through JSON, JSONL, ID-only, and NUL-delimited output;
data goes to stdout while progress and diagnostics go to stderr. See
`cli/README.md` and `fs --help` for the complete command contract.

## Production release

1. Run `./scripts/release-check.sh` on the exact candidate commit and require the
   `Release gate` GitHub check, including its mandatory Docker Compose runtime.
2. Push the tested commit to `main`.
3. In `~/hosting/file-hosting`, run `git pull --ff-only` and verify the desired
   commit with `git rev-parse HEAD`.
4. Run `docker compose up --build -d`, wait for the health check, and inspect
   `docker compose ps` plus `docker compose logs --tail=100 server`.
5. In Cloudflare DNS, keep `files.moulik.dev` as a DNS-only `A` record pointing
   to the host. DNS-only mode avoids Cloudflare proxy upload-size constraints
   for explicitly approved uploads over 1 GiB.
6. In Nginx Proxy Manager, proxy `files.moulik.dev` over HTTP to
   `file-hosting-server:3000`.
7. Add this in the Proxy Host's **Advanced** configuration so large requests
   stream to the application instead of being buffered:

   ```nginx
   client_max_body_size 0;
   proxy_request_buffering off;
   proxy_read_timeout 3600s;
   proxy_send_timeout 3600s;
   send_timeout 3600s;
   ```

8. In NPM's SSL tab, request a Let's Encrypt certificate for
   `files.moulik.dev`, enable Force SSL, and accept the Let's Encrypt terms.
9. Verify the public health route, a small authenticated upload, preview and raw
   downloads, a private-file denial without authentication, and deletion before
   relying on the service.

DNS-only mode means traffic goes directly to Nginx Proxy Manager rather than
Cloudflare's proxy/CDN/WAF. TLS terminates at NPM. To roll back, check out the
previous known-good commit in the production checkout and rerun
`docker compose up --build -d`.
