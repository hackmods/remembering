#!/usr/bin/env bash
# Ships the site to a CapRover app, with the caprover command-line tool (npm install -g caprover, then caprover login).
#   ./scripts/deploy-caprover.sh <machine> <app>
# Both are always named outright, so shipping to the wrong place can't happen by default.
set -e
cd "$(dirname "$0")/.."

if [ -z "$1" ] || [ -z "$2" ]; then echo "usage: ./scripts/deploy-caprover.sh <caprover-machine> <caprover-app>"; exit 1; fi

tar -cf deploy.tar captain-definition Dockerfile package.json package-lock.json server.js lib views public scripts
caprover deploy -n "$1" -a "$2" -t ./deploy.tar
rm -f deploy.tar
