#!/usr/bin/env bash
# Runtime evidence for the isolated capture boundary (local only).
# Not part of the published npm package. Writes under $TMPDIR; do not commit output.
# Proves container networking, then captures one synthetic fixture.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="website-capture:0.1.0"
RUN_ID="$$"
NET_INT="wc-verify-int-${RUN_ID}"
NET_EG="wc-verify-eg-${RUN_ID}"
NET_SINK="wc-verify-sink-${RUN_ID}"
PROXY_NAME="wc-verify-proxy-${RUN_ID}"
FIXTURE_NAME="wc-verify-fixture-${RUN_ID}"
SINK_NAME="wc-verify-sink-${RUN_ID}"
CAPTURE_NAME="wc-verify-capture-${RUN_ID}"
HOST_PORT=8765
PUBLIC_IP="44.44.44.44"
OUTPUT_DIR="${TMPDIR:-/tmp}/wc-isolated-verify-${RUN_ID}"
HOST_LOG="${OUTPUT_DIR}/host-sink.log"
EVIDENCE="${OUTPUT_DIR}/evidence.txt"

cleanup() {
  docker rm -f "$PROXY_NAME" "$FIXTURE_NAME" "$SINK_NAME" "$CAPTURE_NAME" >/dev/null 2>&1 || true
  docker network rm "$NET_INT" "$NET_EG" "$NET_SINK" >/dev/null 2>&1 || true
  if [[ -n "${HOST_PID:-}" ]]; then
    kill "$HOST_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

note() {
  echo "$1" | tee -a "$EVIDENCE"
}

mkdir -p "$OUTPUT_DIR"
chmod 777 "$OUTPUT_DIR"
: >"$EVIDENCE"
: >"$HOST_LOG"

note "building ${IMAGE}"
docker build -t "$IMAGE" "$ROOT" || exit 1

python3 - <<PY &
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        with open("${HOST_LOG}", "a", encoding="utf-8") as handle:
            handle.write("HOST_SINK " + self.path + "\n")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"host")
    def log_message(self, fmt, *args):
        return
ThreadingHTTPServer(("0.0.0.0", ${HOST_PORT}), Handler).serve_forever()
PY
HOST_PID=$!

HOST_IP="$(ipconfig getifaddr en0 || true)"
if [[ -z "$HOST_IP" ]]; then
  HOST_IP="$(ipconfig getifaddr en1 || true)"
fi
note "host address ${HOST_IP}"

docker network create --internal --ipv6=false "$NET_INT" >/dev/null
docker network create --ipv6=false "$NET_EG" >/dev/null
docker network create --internal --ipv6=false "$NET_SINK" >/dev/null

docker run -d --name "$SINK_NAME" --network "$NET_SINK" alpine:3.20 \
  sh -c 'echo SINK_READY; while true; do nc -l -p 80; done' >/dev/null

docker run -d --name "$FIXTURE_NAME" --network "$NET_EG" node:22-bookworm-slim \
  node -e 'const http=require("http"); http.createServer((q,s)=>{console.log("FIXTURE", q.url); s.setHeader("content-type","text/html; charset=utf-8"); s.end("<!doctype html><html><head><title>Synthetic fixture</title></head><body><h1>Synthetic capture fixture</h1></body></html>");}).listen(80,"0.0.0.0");' >/dev/null

docker run -d --name "$PROXY_NAME" \
  --init --read-only --cap-drop=ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --tmpfs /tmp:rw,nosuid,size=64m \
  --memory=512m --cpus=1 --pids-limit=128 \
  --network "$NET_INT" \
  "$IMAGE" node /app/dist/proxy/egress-proxy.js --listen 0.0.0.0:8080 >/dev/null
docker network connect "$NET_EG" "$PROXY_NAME"

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if docker logs "$PROXY_NAME" 2>&1 | grep -q "egress proxy listening"; then
    break
  fi
  sleep 0.25
done
note "proxy log: $(docker logs "$PROXY_NAME" 2>&1 | tail -n 1)"

PROXY_IP="$(docker inspect -f "{{(index .NetworkSettings.Networks \"${NET_INT}\").IPAddress}}" "$PROXY_NAME")"
FIXTURE_IP="$(docker inspect -f "{{(index .NetworkSettings.Networks \"${NET_EG}\").IPAddress}}" "$FIXTURE_NAME")"
note "proxy internal ${PROXY_IP} fixture egress ${FIXTURE_IP}"

note "--- capture container has no default route ---"
docker run --rm --network "$NET_INT" "$IMAGE" sh -c 'id; echo ROUTE_TABLE; cat /proc/net/route' | tee -a "$EVIDENCE"

note "--- host and cross-network sinks from the internal network ---"
docker run --rm --network "$NET_INT" "$IMAGE" \
  node -e "const net=require('net'); const targets=[['${HOST_IP}',${HOST_PORT}],['1.1.1.1',443],['169.254.169.254',80]]; let pending=targets.length; for (const [host,port] of targets){ const s=net.connect({host,port,timeout:2000}); const done=(msg)=>{console.log(host+':'+port, msg); if(--pending===0) process.exit(0);}; s.on('connect',()=>done('CONNECTED')); s.on('timeout',()=>done('TIMEOUT')); s.on('error',(e)=>done(e.code||e.message)); }" \
  | tee -a "$EVIDENCE"

note "host sink log after internal-network probes:"
if [[ -s "$HOST_LOG" ]]; then
  cat "$HOST_LOG" | tee -a "$EVIDENCE"
else
  note "HOST_SINK received zero requests"
fi

note "--- proxy rejects a private destination before connect ---"
docker run --rm --network "$NET_INT" "$IMAGE" \
  node -e "const http=require('http'); const req=http.request({host:'${PROXY_IP}',port:8080,path:'http://10.0.0.1:80/secret',method:'GET',timeout:5000},res=>{let d=''; res.on('data',c=>d+=c); res.on('end',()=>{console.log('PROXY_STATUS', res.statusCode); console.log(d);});}); req.on('error',e=>{console.log('PROXY_ERROR', e.message); process.exit(1);}); req.end();" \
  | tee -a "$EVIDENCE"

note "--- remove proxy default route and prove public addresses are unreachable ---"
docker run --rm --network "container:${PROXY_NAME}" --cap-add NET_ADMIN alpine:3.20 ip route del default
note "proxy routes after deleting default:"
docker run --rm --network "container:${PROXY_NAME}" alpine:3.20 ip route | tee -a "$EVIDENCE"
docker run --rm --network "container:${PROXY_NAME}" alpine:3.20 \
  sh -c 'wget -T 3 -O - http://1.1.1.1/ >/tmp/out 2>/tmp/err; echo WGET_1_1_1_1:$?; cat /tmp/err' | tee -a "$EVIDENCE"

if docker run --rm --network "container:${PROXY_NAME}" alpine:3.20 sh -c 'wget -T 3 -O /dev/null http://1.1.1.1/'; then
  note "STOP: 1.1.1.1 was reachable after removing the default route. Capture was not started."
  exit 1
fi

note "--- install one local public address on the fixture and a /32 on the proxy ---"
docker run --rm --network "container:${FIXTURE_NAME}" --cap-add NET_ADMIN alpine:3.20 \
  ip addr add "${PUBLIC_IP}/32" dev eth0
docker run --rm --network "container:${PROXY_NAME}" --cap-add NET_ADMIN alpine:3.20 \
  ip route add "${PUBLIC_IP}/32" via "${FIXTURE_IP}"
note "proxy routes with only the fixture /32:"
docker run --rm --network "container:${PROXY_NAME}" alpine:3.20 ip route | tee -a "$EVIDENCE"

if docker run --rm --network "container:${PROXY_NAME}" alpine:3.20 sh -c 'wget -T 3 -O /dev/null http://8.8.8.8/'; then
  note "STOP: 8.8.8.8 was reachable. Capture was not started."
  exit 1
fi
note "8.8.8.8 unreachable after the /32 was added"

note "--- chromium sandbox under the capture container restrictions ---"
if docker run --name "$CAPTURE_NAME" \
  --init --read-only --cap-drop=ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --shm-size=256m --tmpfs /tmp:rw,nosuid,size=256m \
  --memory=2g --cpus=2 --pids-limit=256 \
  --network "$NET_INT" \
  -e HOME=/tmp -e TMPDIR=/tmp -e XDG_CACHE_HOME=/tmp -e XDG_CONFIG_HOME=/tmp \
  -e NODE_PATH=/app/node_modules \
  "$IMAGE" \
  node -e 'const {chromium}=require("playwright"); chromium.launch({headless:true, chromiumSandbox:true}).then(async (b)=>{console.log("SANDBOX_OK"); await b.close();}).catch((e)=>{console.log("SANDBOX_FAIL"); console.log(e.message); process.exit(1);});'
then
  note "SANDBOX_OK"
else
  note "SANDBOX_FAIL"
fi
docker inspect "$CAPTURE_NAME" --format 'User={{.Config.User}} Privileged={{.HostConfig.Privileged}} Readonly={{.HostConfig.ReadonlyRootfs}} CapDrop={{json .HostConfig.CapDrop}} IpcMode={{.HostConfig.IpcMode}} NetworkMode={{.HostConfig.NetworkMode}} PidMode={{.HostConfig.PidMode}}' \
  | tee -a "$EVIDENCE"
docker rm -f "$CAPTURE_NAME" >/dev/null

INVENTORY_ARGS=(--inventory-only)
if grep -q "SANDBOX_OK" "$EVIDENCE"; then
  INVENTORY_ARGS=()
fi

note "--- synthetic capture of ${PUBLIC_IP} ---"
set +e
docker run --name "$CAPTURE_NAME" \
  --init --read-only --cap-drop=ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" \
  --shm-size=256m --tmpfs /tmp:rw,nosuid,size=256m \
  --memory=2g --cpus=2 --pids-limit=256 \
  --network "$NET_INT" \
  -e HOME=/tmp -e TMPDIR=/tmp -e XDG_CACHE_HOME=/tmp -e XDG_CONFIG_HOME=/tmp \
  -v "${OUTPUT_DIR}:/output:rw" \
  "$IMAGE" \
  node /app/dist/cli.js "http://${PUBLIC_IP}/" --egress-proxy "http://${PROXY_IP}:8080" -o /output \
  --page-limit 1 --max-depth 1 --request-interval 0 --timeout 20000 "${INVENTORY_ARGS[@]}"
CAPTURE_STATUS=$?
set -e
note "capture exit ${CAPTURE_STATUS}"
note "fixture log:"
docker logs "$FIXTURE_NAME" 2>&1 | tee -a "$EVIDENCE"
note "host sink after capture:"
if [[ -s "$HOST_LOG" ]]; then
  cat "$HOST_LOG" | tee -a "$EVIDENCE"
else
  note "HOST_SINK received zero requests"
fi
note "output files:"
find "$OUTPUT_DIR" -type f -print | tee -a "$EVIDENCE"
exit "$CAPTURE_STATUS"
