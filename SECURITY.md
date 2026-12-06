# Security Policy

## Purpose

Website Capture collects **untrusted** reference material from public websites and optional WordPress exports. It is intended for **authorized** migrations and reconstructions.

## Reporting

Report vulnerabilities privately to Dealer Tech Pros through the security contact for this repository. Do not file public issues that contain exploit details before coordination.

## What is enforced

Offline XML inventory reads a local WXR file. It does not open a socket and does not launch a browser. XML prolog DTD and entity declarations are rejected. The parser is configured with entity processing disabled and a nesting limit. Password-protected and unpublished pages are omitted. Author credentials are not copied into the result. Page HTML and shortcodes remain text.

Live inventory and full browser capture run only when all of the following are true:

1. The process is on Linux and `/proc/net/route` has no IPv4 default route.
2. Direct TCP probes to `1.1.1.1:443` and `169.254.169.254:80` fail with an unreachable network.
3. An HTTP egress proxy is configured as an IP literal. The supplied runner is `scripts/run-isolated-capture.sh`.

An environment variable or the presence of a container marker does not satisfy those checks. The CLI does not read test-only switches.

The runner builds an image from `mcr.microsoft.com/playwright:v1.65.2-jammy` and the locked Playwright package, then:

- attaches the capture container only to a Docker network created with `--internal` and IPv6 disabled
- attaches an egress proxy to that network and to a normal egress network
- runs both as a non-root user, with a read-only root filesystem, `--cap-drop=ALL`, and `no-new-privileges`
- gives Chromium a private `--shm-size` instead of host IPC
- sets CPU, memory, and process limits
- mounts only the chosen output directory
- launches Chromium with `chromiumSandbox: true` and does not add `--no-sandbox`

The proxy resolves each destination once and connects to that address. It rejects non-public addresses, unsupported schemes, credentials, administrative paths, and ports other than 80 and 443. Chromium is pointed at the proxy, QUIC is disabled, and host resolution of other names is disabled so a page cannot replace the proxy's DNS result with its own. WebSockets are not connected. Service workers and downloads are disabled. Forms, including `form.submit()`, are neutralized in the page, and the network route still aborts non-GET/HEAD methods.

Node HTTP uses the same proxy for live capture. Fixture tests can pass an in-process runtime that connects directly; the CLI never does.

Other request controls: response size limits while the body is streaming, a timeout that stays armed until the body finishes, a shared request budget, and the same interval for robots, sitemaps, pages, and assets. Redirect hops are validated again. Same-host HTTP to HTTPS is allowed. Downgrades, other origins, and URL credentials are not.

Output paths are resolved with the real filesystem path. A symlink that moves the output directory, a symlink at a file to be written, and any Git working tree are rejected. Existing files are not overwritten. Raster assets are written only after the magic bytes and image structure identify a JPEG, PNG, GIF, or WebP within the dimension limit. The URL extension and `Content-Type` are not enough.

## Limitations

- **GET and HEAD can change server state.** Blocking other methods does not make a capture side-effect free.
- **Downloaded and rendered files are not scanned and are not malware-free.** A structurally valid image can still be a polyglot. Treat `untrusted-assets/` and `rendered-pages/` as untrusted.
- **The internal-network boundary was checked in a Docker development environment on Apple Silicon.** The capture container had no IPv4 default route. Probes from that network to a listener on the Docker host, to `1.1.1.1`, and to `169.254.169.254` failed immediately with `ENETUNREACH`, and the host listener received no requests. After the proxy default route was removed in a controlled harness, `1.1.1.1` and `8.8.8.8` were unreachable from the proxy before any synthetic capture. The Docker bridge address on the internal subnet is still on-link. This is not a claim about every Docker distribution.
- **The Chromium sandbox did not start on that OrbStack version.** The container was non-root, read-only, `CapDrop=ALL`, `no-new-privileges`, private IPC, and not privileged. Chromium reported `No usable sandbox`. Docker's default seccomp profile blocks the user-namespace call the sandbox needs. The Playwright 1.65.2 seccomp profile crashes this runc instead of starting the container. The tool does not fall back to `--no-sandbox`. Full browser capture is not verified here. An isolated VM whose kernel and container runtime allow Chromium's user-namespace sandbox is the remaining prerequisite.
- **The egress proxy is the component that can open outbound connections.** A defect in the proxy would matter. The capture container cannot open those connections itself while it has no default route.
- **Browser route interception is not the network boundary.** It is an additional control. The boundary is the internal network plus the proxy.
- **WebRTC is disabled in the browser configuration and has no off-subnet route.** That is not a claim that every future Chromium build ignores those flags.
- **Only ports 80 and 443 are supported** for live capture.
- **Approved extra asset origins are opt-in and still have to be public.** Origins discovered in page content are not added automatically.

## Safe use

Capture only sites you are authorized to request. Review the output before reuse. Do not run live capture on the host and expect the CLI to proceed; it is supposed to refuse.
