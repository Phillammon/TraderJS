#!/bin/sh
set -eu

curl --fail --silent --show-error \
  --request POST \
  http://127.0.0.1/internal/reload-certificates
