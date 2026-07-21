#!/usr/bin/env bash
#
# Compiles the two Swift helper binaries used by the MCP server.
# Run this once after cloning, and again whenever you edit either .swift file.
#
# Requires the Xcode Command Line Tools (provides `swiftc`):
#   xcode-select --install
#
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "error: swiftc not found. Install the Xcode Command Line Tools:" >&2
  echo "  xcode-select --install" >&2
  exit 1
fi

echo "Compiling calendar_helper..."
swiftc -O calendar_helper.swift -o calendar_helper

echo "Compiling photos_helper..."
swiftc -O photos_helper.swift -o photos_helper

echo "Done. Built: calendar_helper, photos_helper"
