#!/bin/sh
set -eu

cd -P "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v node >/dev/null || ! command -v npm >/dev/null || [ ! -x ./node_modules/.bin/electron ]; then
	printf '%s\n' "Install Node.js and run npm ci in the LearnHarness project before using this launcher." >&2
	exit 1
fi

listeners=$(/usr/sbin/lsof -nP -tiTCP:3000 -sTCP:LISTEN || true)
if [ -n "$listeners" ]; then
	for pid in $listeners; do
		if /usr/sbin/lsof -a -p "$pid" -d cwd -Fn | /usr/bin/grep -Fxq "n$PWD"; then
			# Electron's single-instance handler focuses the existing window.
			exec env ELECTRON_RUN_AS_NODE= LH_DEV_URL=http://localhost:3000 ./node_modules/.bin/electron .
		fi
	done
	printf '%s\n' "Another application is using port 3000. Close it before opening LearnHarness." >&2
	exit 1
fi

exec npm run desktop:dev
