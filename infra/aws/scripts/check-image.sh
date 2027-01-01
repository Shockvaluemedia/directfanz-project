#!/usr/bin/env bash
# Starts a built app image the way ECS does and checks that it works: database
# migrations on an empty Postgres over TLS, then the site, as a non-root user,
# with every optional service (Stripe included) left off.
#
#   docker build -t directfanz:check . && infra/aws/scripts/check-image.sh directfanz:check
#
# Everything is local and made up; containers and network are removed on exit.
set -euo pipefail
IMAGE="${1:?image name}"
ID="dfz-check-$$"
# Special characters on purpose.
DB_PASSWORD='p@ss/w:rd?#&+%=made-up'
DB_APP_PASSWORD="app'\"p@ss/\$\\%s?made-up"
CRON_SECRET="made-up-cron-secret-$$"

cleanup() { docker rm -f "$ID-app" "$ID-db" "$ID-redis" >/dev/null 2>&1 || true; docker network rm "$ID" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$ID-app" 2>&1 | tail -40 >&2 || true; exit 1; }

docker network create "$ID" >/dev/null
docker run -d --name "$ID-redis" --network "$ID" public.ecr.aws/docker/library/redis:7-alpine >/dev/null
docker run -d --name "$ID-db" --network "$ID" -e POSTGRES_USER=directfanz -e POSTGRES_DB=directfanz \
  -e POSTGRES_PASSWORD="$DB_PASSWORD" public.ecr.aws/docker/library/postgres:16-bookworm \
  -c ssl=on -c ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem -c ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key >/dev/null
for _ in $(seq 1 60); do
  # Over TCP: the image's first-start server listens on its socket only.
  docker exec "$ID-db" pg_isready -q -h 127.0.0.1 -U directfanz && break
  sleep 1
done

settings=(--network "$ID" --init
  -e DB_HOST="$ID-db" -e DB_PORT=5432 -e DB_NAME=directfanz
  -e REDIS_URL="redis://$ID-redis:6379" -e NEXTAUTH_URL=http://localhost:3000 -e NEXT_PUBLIC_APP_URL=http://localhost:3000
  -e NEXTAUTH_SECRET=made-up-nextauth-secret-32-characters -e JWT_SECRET=made-up-jwt-secret-of-32-characters
  -e ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
  -e TOKEN_ENCRYPTION_KEY=made-up-token-key -e CRON_SECRET="$CRON_SECRET"
  -e AWS_REGION=us-east-1 -e AWS_S3_BUCKET_NAME=made-up-bucket -e PLATFORM_FEE_PERCENT=10
  -e STRIPE_SECRET_KEY= -e STRIPE_PUBLISHABLE_KEY= -e STRIPE_WEBHOOK_SECRET= -e STRIPE_CONNECT_WEBHOOK_SECRET=
  -e SENDGRID_API_KEY= -e MARKETING_WEBHOOK_SECRET= -e SMS_INBOUND_TOKEN= -e IVS_PLAYBACK_PRIVATE_KEY=)

echo "Migrations on an empty database"
owner=(-e DB_USERNAME=directfanz -e DB_PASSWORD="$DB_PASSWORD" -e DB_APP_PASSWORD="$DB_APP_PASSWORD")
# Twice: the second run is every later deploy.
for _ in 1 2; do docker run --rm "${settings[@]}" "${owner[@]}" "$IMAGE" directfanz-migrate | tail -3; done
# RDS rotates the owner's password while the site runs; the site must not notice.
docker exec "$ID-db" psql -q -U directfanz -c "ALTER ROLE directfanz PASSWORD 'rotated'"

echo "Starting the site"
docker run -d --name "$ID-app" -p 127.0.0.1::3000 "${settings[@]}" -e DB_USERNAME=directfanz_app -e DB_PASSWORD="$DB_APP_PASSWORD" "$IMAGE" >/dev/null
SITE="http://$(docker port "$ID-app" 3000/tcp | head -1)"
status() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" || true; }
for _ in $(seq 1 60); do [ "$(status "$SITE/api/health")" = 200 ] && break; sleep 1; done

expect() { # name wanted curl-args...
  local name=$1 wanted=$2 got; shift 2
  got=$(status "$@"); [ "$got" = "$wanted" ] || fail "$name answered $got, not $wanted"
  echo "ok: $name ($got)"
}
expect "health check" 200 "$SITE/api/health"
expect "home page" 200 "$SITE/"
expect "sign-in page" 200 "$SITE/auth/signin"
for job in marketing-events party-reminders ticket-refunds account-deletions; do
  expect "$job without the secret" 401 -X POST "$SITE/api/cron/$job"
  expect "$job with the secret" 200 -X POST -H "Authorization: Bearer $CRON_SECRET" "$SITE/api/cron/$job"
done
as_site() { docker exec "$ID-db" psql -tA -U directfanz -c "SET ROLE directfanz_app" -c "$1" 2>&1; }
as_site 'SELECT count(*) FROM users' | grep -qx 0 || fail "the site's login can't read"
# psql exits 1 when the statement is refused, which is what should happen here.
refusal=$(as_site 'DROP TABLE users' || true)
[[ "$refusal" == *'must be owner'* ]] || fail "dropping a table as the site's login answered: $refusal"
echo "ok: the site's login reads rows and can't drop tables"
# The media code's own library, with the paths the image gives it.
duration=$(docker exec "$ID-app" sh -c '"$FFMPEG_PATH" -loglevel error -f lavfi -i sine=duration=2 -y /tmp/tone.mp3 && node -e "
  const ffmpeg = require(\"fluent-ffmpeg\");
  ffmpeg.setFfprobePath(process.env.FFPROBE_PATH);
  ffmpeg.ffprobe(\"/tmp/tone.mp3\", (error, data) => console.log(error ? error.message : Math.round(data.format.duration)));
"' 2>&1 || true)
[ "$duration" = 2 ] || fail "reading a made-up 2 second audio file answered: $duration"
echo "ok: audio files can be made and read"
[ "$(docker exec "$ID-app" id -un)" = node ] || fail "the app does not run as the node user"
if docker logs "$ID-app" 2>&1 | grep -qF -e 'made-up-nextauth' -e 'made-up-jwt' -e "$CRON_SECRET" -e 'p@ss/w:rd' -e 'p%40ss' -e "app'\"p@ss"; then fail "a secret is in the log"; fi
docker stop -t 35 "$ID-app" >/dev/null
echo "Image check passed"
