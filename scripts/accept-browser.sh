#!/usr/bin/env bash
set -euo pipefail
umask 077

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/ecomflow-browser.XXXXXX")
project="ecomflow-browser-$(printf '%s' "${stage##*.}" | tr '[:upper:]' '[:lower:]')"
output=${E2E_OUTPUT_DIR:-"$repo/.local/e2e/$project"}
mkdir -p "$output"
output=$(cd "$output" && pwd)

compose() {
  docker compose --project-name "$project" --env-file "$stage/acceptance.env" \
    -f "$repo/docker-compose.yml" -f "$repo/docker-compose.local.yml" -f "$stage/catalog-acceptance.yml" "$@"
}

cleanup() {
  local status=$?
  if [[ -n "${minio_container:-}" ]] && [[ "$(docker inspect --format '{{.State.Paused}}' "$minio_container" 2>/dev/null)" == true ]]; then
    docker unpause "$minio_container" > "$output/storage-cleanup.log" 2>&1 || status=1
  fi
  if [ "$status" -ne 0 ]; then
    compose ps --all > "$output/compose-ps.txt" 2>&1 || true
    compose logs --no-color > "$output/compose.log" 2>&1 || true
  fi
  compose down -v > "$output/compose-cleanup.log" 2>&1 || status=1
  rm -rf -- "$stage"
  exit "$status"
}

port=${ECOMFLOW_LOCAL_PORT:-55173}
if [[ ! "$port" =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  printf '%s\n' 'ECOMFLOW_LOCAL_PORT must be a valid local TCP port.' >&2
  rm -rf -- "$stage"
  exit 1
fi
printf 'ECOMFLOW_LOCAL_PORT=%s\nECOMFLOW_PRIVACY_CADDYFILE=%s\n' "$port" "$repo/deploy/Caddyfile" > "$stage/acceptance.env"
cat > "$stage/catalog-acceptance.yml" <<'YAML'
services:
  api:
    environment:
      COMMERCE_DATA_GATEWAY_SCOPES: '[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"acceptance-ozon"}]'
  privacy_proxy:
    image: caddy:2.8-alpine
    environment:
      APP_DOMAIN: ':80'
      ACME_EMAIL: ops@acceptance.test
    volumes:
      - ${ECOMFLOW_PRIVACY_CADDYFILE:?select the candidate Caddyfile}:/etc/caddy/Caddyfile:ro
    healthcheck:
      test: ["CMD", "wget", "-qO", "/dev/null", "http://127.0.0.1/api/health"]
      interval: 2s
      timeout: 2s
      retries: 10
YAML
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

compose config --quiet
compose up -d --build --wait --wait-timeout 120 frontend arq_worker
compose exec -T api python -m scripts.seed_defaults --if-empty
minio_container=$(compose ps --quiet minio)
test -n "$minio_container"

# Render test files from the shipped photograph without calling a media provider.
image_fixture=$(cat <<'PY'
from PIL import Image, ImageOps
from io import BytesIO
import sys

photo = Image.open(BytesIO(sys.stdin.buffer.read()))
ImageOps.pad(ImageOps.exif_transpose(photo).convert("RGB"), (720, int(sys.argv[1]))).save(sys.stdout.buffer, "PNG")
PY
)
photo="$repo/frontend/src/assets/images/sku_grinder_source_1795855429829.jpg"
compose exec -T api python -c "$image_fixture" 960 < "$photo" > "$stage/acceptance-image.png"
compose exec -T api python -c "$image_fixture" 720 < "$photo" > "$stage/acceptance-square.png"
compose exec -T api python -c '
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
import sys

with TemporaryDirectory() as directory:
    frame = Path(directory) / "acceptance.png"
    frame.write_bytes(sys.stdin.buffer.read())
    clip = Path(directory) / "acceptance.webm"
    run(["ffmpeg", "-v", "error", "-loop", "1", "-framerate", "12", "-i", str(frame),
         "-vf", "scale=360:480,pad=360:640:0:80,setsar=1,format=yuv420p",
         "-t", "8", "-c:v", "libvpx-vp9", "-threads", "2", str(clip)], check=True)
    sys.stdout.buffer.write(clip.read_bytes())
' < "$stage/acceptance-image.png" > "$stage/acceptance-video.webm"

# Optional reviewed-sample run with a provider-generated Ozon image.
if [[ -n "${E2E_EXTERNAL_IMAGE_PNG:-}" ]]; then
  cp "$E2E_EXTERNAL_IMAGE_PNG" "$stage/acceptance-image.png"
fi

password=$(openssl rand -hex 18)
email=$(printf '%s\n%s\n' "$password" "$password" | compose exec -T api \
  python -m scripts.reset_admin_password | awk '/^administrator password reset: / {print $4}')
test -n "$email"
(
  cd "$repo/frontend"
  E2E_BASE_URL="http://127.0.0.1:$port" E2E_OUTPUT_DIR="$output" E2E_EMAIL="$email" \
    E2E_PASSWORD="$password" E2E_LOCAL_TLS=0 E2E_WORKFLOW_ACCEPTANCE=1 E2E_MEDIA_FIXTURES="$stage" \
    E2E_COMPOSE_PROJECT="$project" E2E_MINIO_CONTAINER="$minio_container" npm run test:e2e
)
compose exec -T api python -m scripts.listing_ozon_acceptance \
  < "$output/listing-preparation.json" > "$output/listing-ozon.json"
compose exec -T api python -m scripts.ozon_fbs_acceptance > "$output/ozon-fbs.json"
compose exec -T api alembic check > "$output/alembic-check.log" 2>&1
(
  cd "$repo/frontend"
  E2E_BASE_URL="http://127.0.0.1:$port" E2E_OUTPUT_DIR="$output" E2E_EMAIL="$email" \
    E2E_PASSWORD="$password" node scripts/e2e-catalog-identity.mjs
  E2E_BASE_URL="http://127.0.0.1:$port" E2E_OUTPUT_DIR="$output" E2E_EMAIL="$email" \
    E2E_PASSWORD="$password" node scripts/e2e-fbs-labels.mjs
)
compose exec -T api python -m scripts.listing_evidence_race_acceptance \
  < "$output/listing-preparation.json" > "$output/listing-evidence-race.json"
compose exec -T api python -m scripts.listing_submission_acceptance > "$output/listing-submission.json"
compose exec -T api python -m scripts.commerce_snapshot_time_acceptance > "$output/commerce-snapshot-time.json"
compose exec -T api python -m scripts.oauth_rotation_acceptance > "$output/oauth-rotation.json"

zip_verifier=$(cat <<'PY'
import hashlib
import io
import json
import sys
import zipfile

content = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(content)) as archive:
    assert archive.testzip() is None
    manifest = json.loads(archive.read("manifest.json"))
    assert manifest["purpose"] == "review"
    images = [task for task in manifest["tasks"] if task["task_type"] != "video"]
    videos = [task for task in manifest["tasks"] if task["task_type"] == "video"]
    assert len(images) == 8 and len(videos) == 2
    for task in images:
        assert task["image_check"]["status"] == "PREVIEW"
        assert archive.read(task["archive_path"]), "preview entry is empty"
    assert all(not task["archive_path"] for task in videos)
    print(json.dumps({"sha256": hashlib.sha256(content).hexdigest(), "sku": manifest["sku_code"],
                      "preview_files": len(images), "video_files": 0}, indent=2))
PY
)
compose exec -T api python -c "$zip_verifier" < "$output/review.zip" > "$output/archive.json"

delivery_verifier=$(cat <<'PY'
import hashlib
import io
import json
import sys
import zipfile

profile_id, expected_ratio, receipt = sys.argv[1:]
expected = json.loads(receipt)[profile_id]
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.testzip() is None
    manifest = json.loads(archive.read("manifest.json"))
    assert manifest["purpose"] == "delivery" and manifest["delivery_profile"]["id"] == profile_id
    bundled = [item for item in [*manifest["tasks"], *manifest["artifacts"]] if item["archive_path"]]
    assert len(bundled) == 1
    item = bundled[0]
    review = item["media_review"]
    assert review["id"] == expected["review_id"] and review["reviewed_by"] == expected["reviewed_by"]
    submitter = item["video_check"]["uploaded_by"] if profile_id == "tiktok_video" else item["origin"]["submitted_by"]
    assert submitter == expected["submitted_by"] and submitter != review["reviewed_by"]
    file_sha = hashlib.sha256(archive.read(item["archive_path"])).hexdigest()
    assert file_sha == expected["sha256"] == review["output_sha256"]
    assert item["delivery_media"]["display_ratio"] == expected_ratio
    if profile_id == "tiktok_video":
        assert abs(item["delivery_media"]["duration_seconds"] - 8) <= 0.25
    print(json.dumps({"profile": profile_id, "sku": manifest["sku_code"], "verified_media_sha256": file_sha}))
PY
)
receipt=$(cat "$output/external-media.json")
compose exec -T api python -c "$delivery_verifier" ozon_images 3:4 "$receipt" < "$output/ozon_images.zip" > "$output/ozon-verification.json"
compose exec -T api python -c "$delivery_verifier" tiktok_video 9:16 "$receipt" < "$output/tiktok_video.zip" > "$output/tiktok-verification.json"
for profile in amazon_images ozon_images tiktok_video; do
  compose exec -T api sh -c 'umask 077; cat > "/tmp/$1.zip"' sh "$profile" < "$output/$profile.zip"
done
compose exec -T api python -m scripts.verify_marketplace_delivery \
  --amazon /tmp/amazon_images.zip --ozon /tmp/ozon_images.zip --tiktok /tmp/tiktok_video.zip \
  --browser-timing /dev/stdin < "$output/browser-delivery-timing.json" \
  > "$output/multi-platform-delivery.json"
python3 -c '
import json, sys
report = json.load(sys.stdin)
assert report["verified"]
evidence = report["production_evidence"]
assert evidence["status"] == "incomplete"
assert {"browser_run_is_rehearsal", "rendered_profile_media_missing"}.issubset(evidence["findings"])
' < "$output/multi-platform-delivery.json"
compose exec -T api python -m scripts.intel_release_acceptance > "$output/intel-release-fixture.json"
(
  cd "$repo/frontend"
  E2E_BASE_URL="http://127.0.0.1:$port" E2E_OUTPUT_DIR="$output" E2E_EMAIL="$email" \
    E2E_PASSWORD="$password" node scripts/e2e-intel-release.mjs
)
compose up -d --no-deps --wait --wait-timeout 30 privacy_proxy
printf '%s\n%s\n' "$email" "$password" | compose exec -T api python -m scripts.request_log_acceptance \
  http://frontend http://privacy_proxy > "$output/request-log-probe.json"
compose exec -T api python -m scripts.request_trace_acceptance > "$output/request-trace-privacy.json"
log_verifier=$(cat <<'PY'
import json
import re
import sys

service = sys.argv[1]
records = sys.stdin.read()
assert not re.search(r'ecomflow-log-[a-z-]+-canary|X-Amz-(Signature|Credential|Security-Token)=', records, re.I), service
media = [line for line in records.splitlines() if '/api/media/raw/' in line]
assert any(re.search(r'\b206\b', line) for line in media), service
assert any(re.search(r'\b401\b', line) for line in media), service
assert '/api/oauth/callback' in records, service
print(json.dumps({"service": service, "sensitive_query_values": 0, "retained_media_statuses": [206, 401]}))
PY
)
for service in api frontend privacy_proxy; do
  compose logs --no-color "$service" | python3 -c "$log_verifier" "$service"
done > "$output/request-log-privacy.jsonl"
printf 'Browser acceptance and archive verification passed. Evidence: %s\n' "$output"
