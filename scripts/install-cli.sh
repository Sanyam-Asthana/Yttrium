#!/bin/sh
# Install the `ytt` command-line helper for Yttrium.
#
# Usage:
#   scripts/install-cli.sh [--user | --system] [--dest DIR] [--source PATH]
#
# Default: tries /usr/local/bin (prompting for sudo if needed), then falls back
# to ~/.local/bin. With --user it always installs to ~/.local/bin.

set -eu

usage() {
  cat <<'EOF'
Usage: install-cli.sh [options]

Options:
  --user           Install to ~/.local/bin (no sudo)
  --system         Prefer /usr/local/bin (default when writable / via sudo)
  --dest DIR       Install into a specific directory
  --source PATH    Use a specific ytt script (e.g. the copy bundled inside
                   Yttrium.app/Contents/Resources/ytt)
  -h, --help       Show this help
EOF
}

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
SRC="$SCRIPT_DIR/ytt"
DEST_DIR=""
MODE="auto"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --user) MODE="user" ;;
    --system) MODE="system" ;;
    --dest)
      shift
      DEST_DIR="${1:-}"
      [ -n "$DEST_DIR" ] || { echo "install-cli: --dest requires a directory" >&2; exit 2; }
      ;;
    --source)
      shift
      SRC="${1:-}"
      [ -n "$SRC" ] || { echo "install-cli: --source requires a path" >&2; exit 2; }
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "install-cli: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ ! -f "$SRC" ]; then
  echo "install-cli: ytt script not found: $SRC" >&2
  exit 1
fi

copy_into() {
  target_dir="$1"
  mkdir -p "$target_dir" 2>/dev/null || return 1
  [ -w "$target_dir" ] || return 1
  cp "$SRC" "$target_dir/ytt.tmp.$$" || return 1
  chmod 755 "$target_dir/ytt.tmp.$$" || return 1
  mv -f "$target_dir/ytt.tmp.$$" "$target_dir/ytt" || return 1
  return 0
}

installed_dir=""
case "$MODE" in
  user)
    user_dir="$HOME/.local/bin"
    if copy_into "$user_dir"; then
      installed_dir="$user_dir"
    else
      echo "install-cli: could not write to $user_dir" >&2
      exit 1
    fi
    ;;
  *)
    if [ -n "$DEST_DIR" ]; then
      if copy_into "$DEST_DIR"; then
        installed_dir="$DEST_DIR"
      else
        echo "install-cli: could not write to $DEST_DIR" >&2
        exit 1
      fi
    elif copy_into "/usr/local/bin"; then
      installed_dir="/usr/local/bin"
    elif command -v sudo >/dev/null 2>&1 && [ -t 0 ]; then
      echo "Installing ytt to /usr/local/bin (administrator privileges required)…"
      if sudo mkdir -p /usr/local/bin &&
         sudo cp "$SRC" /usr/local/bin/ytt.tmp.$$ &&
         sudo chmod 755 /usr/local/bin/ytt.tmp.$$ &&
         sudo mv -f /usr/local/bin/ytt.tmp.$$ /usr/local/bin/ytt; then
        installed_dir="/usr/local/bin"
      else
        echo "install-cli: sudo install failed; falling back to ~/.local/bin" >&2
      fi
    fi
    if [ -z "$installed_dir" ]; then
      user_dir="$HOME/.local/bin"
      if copy_into "$user_dir"; then
        installed_dir="$user_dir"
      else
        echo "install-cli: could not install into ~/.local/bin either" >&2
        exit 1
      fi
    fi
    ;;
esac

echo "Installed ytt to $installed_dir/ytt"
case ":${PATH:-}:" in
  *":$installed_dir:"*) ;;
  *) echo "Note: $installed_dir is not in your PATH — add it to use 'ytt' from any terminal." ;;
esac

if [ "$(uname -s)" = "Darwin" ] && [ -d "/Applications/Yttrium.app" ]; then
  echo "Yttrium.app found in /Applications."
fi
