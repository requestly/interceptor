#!/usr/bin/env bash
# Stop on the first failed step, so a failed build is never copied to public/ and deployed.
set -e

env=$1
if [[ -z $1 ]]; then
    env="beta"
fi

npm run build

cp -r build/* ../public/
