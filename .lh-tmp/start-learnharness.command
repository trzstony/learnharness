#!/bin/zsh -l
# Starts LearnHarness in development mode (desktop window).
# Double-click from Finder, or run in Terminal. Close this window to stop the app.
cd "$(dirname "$0")/.." || exit 1
echo "LearnHarness — $(pwd)"

if ! command -v npm >/dev/null 2>&1; then
	echo
	echo "Node.js (npm) was not found. Install it from https://nodejs.org (LTS) or with: brew install node"
	echo "Then double-click this file again."
	read -k1 "?Press any key to close…"
	exit 1
fi

if [ ! -d node_modules ]; then
	echo "First run: installing dependencies (a few minutes)…"
	npm ci || { read -k1 "?npm ci failed — press any key to close…"; exit 1; }
	npm run plugins:setup || { read -k1 "?plugin setup failed — press any key to close…"; exit 1; }
fi

# Manim animations: used when a Python with manim is available.
if [ -x "$HOME/manim-venv/bin/python" ]; then
	export LH_MANIM_PYTHON="$HOME/manim-venv/bin/python"
	echo "Manim: $LH_MANIM_PYTHON"
else
	echo "Manim: not set up (animations disabled). See the chat for the two setup commands."
fi

npm run desktop:dev
