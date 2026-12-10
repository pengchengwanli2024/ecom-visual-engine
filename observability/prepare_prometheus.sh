#!/bin/sh
set -eu

config_source=$1
config_dir=$2
remote_url=${PROMETHEUS_REMOTE_WRITE_URL:-}
remote_token=${PROMETHEUS_REMOTE_WRITE_TOKEN:-}
deployment=${PROMETHEUS_DEPLOYMENT:-}

if [ -n "$remote_url$remote_token" ]; then
    case "$remote_url" in
        https://*) ;;
        *) echo 'PROMETHEUS_REMOTE_WRITE_URL must use HTTPS' >&2; exit 1 ;;
    esac
    case "$remote_url" in
        *[![:graph:]]*|*\?*|*\#*|*@*)
            echo 'PROMETHEUS_REMOTE_WRITE_URL must omit whitespace, credentials, query and fragment' >&2
            exit 1
            ;;
    esac
    case "$remote_token" in
        ''|*[![:graph:]]*) echo 'PROMETHEUS_REMOTE_WRITE_TOKEN is missing or invalid' >&2; exit 1 ;;
    esac
    case "$deployment" in
        ''|*[!A-Za-z0-9.-]*) echo 'PROMETHEUS_DEPLOYMENT is missing or invalid' >&2; exit 1 ;;
    esac
fi

umask 077
config=$(mktemp "$config_dir/.prometheus.XXXXXX")
token_file=$(mktemp "$config_dir/.remote-token.XXXXXX")
trap 'rm -f "$config" "$token_file"' EXIT
cat "$config_source" > "$config"
if [ -n "$remote_url" ]; then
    yaml_url=$(printf '%s' "$remote_url" | sed "s/'/''/g")
    endpoint_hash=$(printf '%s' "$remote_url" | sha256sum | cut -d ' ' -f 1)
    token_name="remote_write_token.$endpoint_hash"
    cat >> "$config" <<EOF

remote_write:
  - name: ecomflow-long-term
    url: '$yaml_url'
    follow_redirects: false
    authorization:
      type: Bearer
      credentials_file: /run/secrets/$token_name
    queue_config:
      retry_on_http_429: true
    write_relabel_configs:
      - target_label: ecomflow_deployment
        replacement: '$deployment'
EOF
    printf '%s\n' "$remote_token" > "$token_file"
    chmod 644 "$token_file"
    mv -f "$token_file" "$config_dir/$token_name"
fi
printf '%s\n' "$METRICS_TOKEN" > "$config_dir/metrics_token"
chmod 644 "$config_dir/metrics_token" "$config"
mv -f "$config" "$config_dir/prometheus.yml"
for prior_token in "$config_dir"/remote_write_token.*; do
    if [ "$(basename "$prior_token")" != "${token_name:-}" ]; then
        rm -f "$prior_token"
    fi
done
