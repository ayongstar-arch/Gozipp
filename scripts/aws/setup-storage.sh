#!/usr/bin/env bash
# Provision the two S3 buckets GOZIPP uses (AWS Starter Kit: Object Storage).
# Runs the AWS CLI in a container, so nothing has to be installed on the host.
#
#   bash scripts/aws/setup-storage.sh
#
# Buckets come from .env:
#   AWS_S3_BUCKET          public media (avatars, car photos, station images)
#   AWS_S3_PRIVATE_BUCKET  private KYC documents (ID cards, driving licences)
#
# Safe to re-run: every step is idempotent.
set -euo pipefail
cd "$(dirname "$0")/../.."

[ -f .env ] || { echo "Missing .env" >&2; exit 1; }
get_env() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e 's/[[:space:]]*#.*//'; }

for key in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_REGION AWS_S3_BUCKET AWS_S3_PRIVATE_BUCKET; do
  [ -n "$(get_env "$key")" ] || { echo "Missing ${key} in .env" >&2; exit 1; }
done

REGION="$(get_env AWS_REGION)"
PUBLIC="$(get_env AWS_S3_BUCKET)"
PRIVATE="$(get_env AWS_S3_PRIVATE_BUCKET)"
PUBLIC_URL="$(get_env S3_PUBLIC_URL)"

if [ "$PUBLIC" = "$PRIVATE" ]; then
  echo "AWS_S3_BUCKET and AWS_S3_PRIVATE_BUCKET must differ (public media vs private KYC)" >&2
  exit 1
fi

aws_cli() {
  docker run --rm -i \
    -e AWS_ACCESS_KEY_ID="$(get_env AWS_ACCESS_KEY_ID)" \
    -e AWS_SECRET_ACCESS_KEY="$(get_env AWS_SECRET_ACCESS_KEY)" \
    -e AWS_DEFAULT_REGION="$REGION" \
    amazon/aws-cli "$@"
}

create_bucket() {
  local bucket="$1"
  if aws_cli s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    echo "    ${bucket} already exists"
    return
  fi
  if [ "$REGION" = "us-east-1" ]; then
    aws_cli s3api create-bucket --bucket "$bucket" >/dev/null
  else
    aws_cli s3api create-bucket --bucket "$bucket" \
      --create-bucket-configuration "LocationConstraint=${REGION}" >/dev/null
  fi
  echo "    created ${bucket}"
}

echo "==> Public media bucket: ${PUBLIC}"
create_bucket "$PUBLIC"
aws_cli s3api put-public-access-block --bucket "$PUBLIC" \
  --public-access-block-configuration \
  BlockPublicAcls=false,IgnorePublicAcls=false,BlockPublicPolicy=false,RestrictPublicBuckets=false >/dev/null
aws_cli s3api put-bucket-policy --bucket "$PUBLIC" --policy "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [{
    \"Sid\": \"PublicReadMedia\",
    \"Effect\": \"Allow\",
    \"Principal\": \"*\",
    \"Action\": \"s3:GetObject\",
    \"Resource\": \"arn:aws:s3:::${PUBLIC}/*\"
  }]
}" >/dev/null
aws_cli s3api put-bucket-cors --bucket "$PUBLIC" --cors-configuration "{
  \"CORSRules\": [{
    \"AllowedOrigins\": [\"https://gozipp.app\", \"https://www.gozipp.app\", \"https://admin.gozipp.app\", \"https://driver.gozipp.app\"],
    \"AllowedMethods\": [\"GET\", \"HEAD\"],
    \"AllowedHeaders\": [\"*\"],
    \"MaxAgeSeconds\": 86400
  }]
}" >/dev/null
echo "    public read + CORS configured"

echo "==> Private KYC bucket: ${PRIVATE}"
create_bucket "$PRIVATE"
aws_cli s3api put-public-access-block --bucket "$PRIVATE" \
  --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true >/dev/null
aws_cli s3api put-bucket-encryption --bucket "$PRIVATE" \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}' >/dev/null
aws_cli s3api put-bucket-versioning --bucket "$PRIVATE" \
  --versioning-configuration Status=Enabled >/dev/null
# Database dumps are written here by scripts/aws/backup-db.sh.
aws_cli s3api put-bucket-lifecycle-configuration --bucket "$PRIVATE" \
  --lifecycle-configuration '{
  "Rules": [
    {
      "ID": "expire-db-backups",
      "Filter": { "Prefix": "backups/db/" },
      "Status": "Enabled",
      "Expiration": { "Days": 30 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 7 }
    }
  ]
}' >/dev/null
echo "    private + AES256 + versioning + 30-day backup expiry configured"

echo
echo "Storage ready."
if [ -n "$PUBLIC_URL" ]; then
  echo "Public base URL used by the app: ${PUBLIC_URL}"
  echo "Point S3_PUBLIC_URL at https://${PUBLIC}.s3.${REGION}.amazonaws.com (or a CloudFront distribution in front of it)."
else
  echo "Tip: set S3_PUBLIC_URL=https://${PUBLIC}.s3.${REGION}.amazonaws.com (or a CloudFront domain)."
fi
