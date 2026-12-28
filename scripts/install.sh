#!/usr/bin/env bash
# Yttrium installer for Linux and macOS.
#
# Downloads a release from GitHub (or a local mirror via env overrides),
# verifies its SHA256 checksum when SHA256SUMS is available, and installs:
#   Linux: .deb (Debian/Ubuntu), .rpm (Fedora/RHEL/SUSE) or AppImage fallback
#   macOS: Yttrium.app from the .dmg for your Mac's architecture (+ bundled ytt CLI)
#
# Usage:
#   install.sh [--version TAG] [--user | --system] [--format FORMAT]
#   install.sh --uninstall [--user | --system]
#
# Environment overrides:
#   YTTRIUM_REPO      GitHub owner/repo (default: Sanyam-Asthana/Yttrium)
#   YTTRIUM_VERSION   Release tag (default: latest)
#   YTTRIUM_FORMAT    Linux package format: auto | deb | rpm | appimage
#   YTTRIUM_API_BASE  API base URL (default: https://api.github.com)

set -euo pipefail

REPO="${YTTRIUM_REPO:-Sanyam-Asthana/Yttrium}"
API_BASE="${YTTRIUM_API_BASE:-https://api.github.com}"
VERSION="${YTTRIUM_VERSION:-latest}"
MODE="auto"      # auto | user | system
FORMAT="${YTTRIUM_FORMAT:-auto}"
ACTION="install"
TMP=""
MOUNT_DIR=""
ASSET_NAME=""
ASSET_URL=""
RELEASE_JSON=""
ASSET_PAIRS=""
CHECKSUM_FILE=""

die() {
  echo "install.sh: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Yttrium installer for Linux and macOS.

Usage:
  install.sh [options]
  install.sh --uninstall [--user | --system]

Options:
  --version TAG      Release tag to install (default: latest)
  --user             Install without administrator privileges:
                       Linux: AppImage in ~/.local/opt/yttrium + ~/.local/bin/ytt
                       macOS: ~/Applications/Yttrium.app + ~/.local/bin/ytt
  --system           Install system-wide (default; uses sudo if needed):
                       Linux: native .deb/.rpm if available, else AppImage
                       macOS: /Applications/Yttrium.app + /usr/local/bin/ytt
  --format FORMAT    Linux only: auto | deb | rpm | appimage
  --repo OWNER/REPO  GitHub repository (default: Sanyam-Asthana/Yttrium)
  --uninstall        Remove an installed AppImage/Yttrium.app and the ytt CLI
                     (user notes and config/themes are left untouched)
  -h, --help         Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version|-v)
      shift
      [ "$#" -gt 0 ] || die "--version requires a tag"
      VERSION="$1"
      ;;
    --user) MODE="user" ;;
    --system) MODE="system" ;;
    --format)
      shift
      [ "$#" -gt 0 ] || die "--format requires a value"
      FORMAT="$1"
      ;;
    --repo)
      shift
      [ "$#" -gt 0 ] || die "--repo requires owner/repo"
      REPO="$1"
      ;;
    --uninstall) ACTION="uninstall" ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "install.sh: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

OS="$(uname -s)"
RAW_ARCH="$(uname -m)"

case "$OS" in
  Linux|Darwin) ;;
  *)
    die "unsupported OS: $OS (this installer supports Linux and macOS; on Windows download an installer from the releases page)"
    ;;
esac

cleanup() {
  if [ -n "$MOUNT_DIR" ] && [ -d "$MOUNT_DIR" ]; then
    hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  fi
  if [ -n "$TMP" ] && [ -d "$TMP" ]; then
    rm -rf "$TMP"
  fi
  return 0
}
trap cleanup EXIT

fetch_url() { # url destination [api]
  url="$1"
  dest="$2"
  api="${3:-}"
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$api" ]; then
      curl -fsSL --retry 3 --connect-timeout 20 \
        -H "Accept: application/vnd.github+json" \
        -H "User-Agent: yttrium-install" \
        -o "$dest" "$url"
    else
      curl -fsSL --retry 3 --connect-timeout 20 -o "$dest" "$url"
    fi
  elif command -v wget >/dev/null 2>&1; then
    if [ -n "$api" ]; then
      wget -q --header="Accept: application/vnd.github+json" \
        --header="User-Agent: yttrium-install" -O "$dest" "$url"
    else
      wget -q -O "$dest" "$url"
    fi
  else
    die "curl or wget is required"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 -r "$1" | awk '{print $1}'
  else
    die "no SHA-256 tool found (need sha256sum, shasum or openssl)"
  fi
}

verify_asset() { # filename path
  file="$1"
  path="$2"
  if [ -z "$CHECKSUM_FILE" ] || [ ! -f "$CHECKSUM_FILE" ]; then
    echo "Warning: SHA256SUMS not found in the release; skipping checksum verification." >&2
    return 0
  fi
  expected="$(awk -v f="$file" '$2 == f || $2 == ("*" f) || $2 == ("./" f) { print $1; exit }' "$CHECKSUM_FILE" | tr 'A-F' 'a-f')"
  if [ -z "$expected" ]; then
    echo "Warning: no checksum entry for $file; skipping verification." >&2
    return 0
  fi
  actual="$(sha256_of "$path" | tr 'A-F' 'a-f')"
  if [ "$expected" != "$actual" ]; then
    die "checksum mismatch for $file (expected $expected, got $actual)"
  fi
  echo "Verified SHA-256 checksum for $file"
}

download_asset() { # name url destination
  echo "Downloading $1…"
  fetch_url "$2" "$3" || die "failed to download $1 from $2"
  verify_asset "$1" "$3"
}

# Sets ASSET_NAME and ASSET_URL from the parsed release asset list.
pick_asset() { # regex (case-insensitive, matched against the file name)
  pat="$(printf '%s' "$1" | tr 'A-Z' 'a-z')"
  line="$(awk -F '|' -v pat="$pat" 'tolower($1) ~ pat { print $0; exit }' "$ASSET_PAIRS")"
  [ -n "$line" ] || return 1
  ASSET_NAME="${line%%|*}"
  ASSET_URL="${line#*|}"
  return 0
}

run_privileged() {
  if [ "$(id -u)" = "0" ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "administrator privileges are required (sudo not found)"
  fi
}

uninstall_yttrium() {
  if [ "$OS" = "Darwin" ]; then
    removed=0
    if [ "$MODE" = "user" ]; then
      app_list=("$HOME/Applications/Yttrium.app")
      cli_list=("$HOME/.local/bin/ytt")
    else
      app_list=("/Applications/Yttrium.app" "$HOME/Applications/Yttrium.app")
      cli_list=("/usr/local/bin/ytt" "$HOME/.local/bin/ytt")
    fi
    for app in "${app_list[@]}"; do
      if [ -d "$app" ]; then
        if [ -w "$(dirname "$app")" ]; then
          rm -rf "$app"
        else
          run_privileged rm -rf "$app"
        fi
        echo "Removed $app"
        removed=1
      fi
    done
    for cli in "${cli_list[@]}"; do
      if [ -e "$cli" ] || [ -L "$cli" ]; then
        if [ -w "$(dirname "$cli")" ]; then
          rm -f "$cli"
        else
          run_privileged rm -f "$cli"
        fi
        echo "Removed $cli"
        removed=1
      fi
    done
    [ "$removed" = 1 ] || echo "No Yttrium installation found in the selected locations."
    echo "Your settings and themes in ~/Library/Application Support/com.yttrium.app were kept."
    return 0
  fi

  removed=0
  app_dir="$HOME/.local/opt/yttrium"
  if [ -d "$app_dir" ]; then
    rm -rf "$app_dir"
    echo "Removed $app_dir"
    removed=1
  fi
  for file in "$HOME/.local/bin/ytt" \
              "$HOME/.local/share/applications/yttrium.desktop" \
              "$HOME/.local/share/icons/hicolor/128x128/apps/yttrium.png"; do
    if [ -e "$file" ] || [ -L "$file" ]; then
      rm -f "$file"
      echo "Removed $file"
      removed=1
    fi
  done
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
  fi
  if [ "$removed" = 0 ] && [ ! -e /usr/bin/ytt ]; then
    echo "No user-level Yttrium installation found."
  fi
  if [ "$MODE" != "user" ] && [ -e /usr/bin/ytt ]; then
    echo "If Yttrium was installed from a .deb or .rpm package, remove it with your package manager"
    echo "(e.g. 'sudo apt remove yttrium' or 'sudo dnf remove Yttrium')."
  fi
  echo "Your settings and themes in ~/.config/com.yttrium.app were kept."
  return 0
}

if [ "$ACTION" = "uninstall" ]; then
  uninstall_yttrium
  exit 0
fi

# ---------------------------------------------------------------------------
# Fetch release metadata and assets
# ---------------------------------------------------------------------------

TMP="$(mktemp -d "${TMPDIR:-/tmp}/yttrium-install.XXXXXX")"
RELEASE_JSON="$TMP/release.json"
ASSET_PAIRS="$TMP/assets.txt"

if [ "$VERSION" = "latest" ]; then
  api_url="$API_BASE/repos/$REPO/releases/latest"
else
  api_url="$API_BASE/repos/$REPO/releases/tags/$VERSION"
fi

echo "Fetching release information from $REPO ($VERSION)…"
fetch_url "$api_url" "$RELEASE_JSON" api || die "could not fetch release metadata from $api_url"

if grep -q '"message"[[:space:]]*:[[:space:]]*"Not Found"' "$RELEASE_JSON" 2>/dev/null; then
  die "release not found: $REPO $VERSION"
fi

# Parse the release JSON's assets array. GitHub's REST API may return compact
# single-line JSON (as well as pretty-printed JSON), so flatten newlines first
# and scan the assets array directly for each asset's name + download URL.
tr -d '\r\n' < "$RELEASE_JSON" > "$TMP/release.flat.json"
awk '
  {
    s = $0
    start = index(s, "\"assets\":")
    if (start == 0) exit
    s = substr(s, start + length("\"assets\":"))
    sub(/^[[:space:]]*\[/, "", s)
    if (match(s, /\][[:space:]]*,[[:space:]]*"tarball_url"/)) {
      s = substr(s, 1, RSTART - 1)
    }

    while (length(s) > 0) {
      if (!match(s, /"name"[[:space:]]*:[[:space:]]*"[^"]*"/)) break
      nameTok = substr(s, RSTART, RLENGTH)
      sub(/^"name"[[:space:]]*:[[:space:]]*"/, "", nameTok)
      sub(/"$/, "", nameTok)
      s = substr(s, RSTART + RLENGTH)

      if (!match(s, /"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]*"/)) break
      urlTok = substr(s, RSTART, RLENGTH)
      sub(/^"browser_download_url"[[:space:]]*:[[:space:]]*"/, "", urlTok)
      sub(/"$/, "", urlTok)
      s = substr(s, RSTART + RLENGTH)

      if (nameTok != "" && urlTok != "") {
        print nameTok "|" urlTok
      }
    }
  }
' "$TMP/release.flat.json" > "$ASSET_PAIRS"

if [ ! -s "$ASSET_PAIRS" ]; then
  die "no downloadable assets found in release $REPO $VERSION"
fi

# Optional SHA256SUMS asset (attached by the release workflow).
if pick_asset '^sha256sums$'; then
  CHECKSUM_FILE="$TMP/SHA256SUMS"
  if fetch_url "$ASSET_URL" "$CHECKSUM_FILE"; then
    :
  else
    CHECKSUM_FILE=""
  fi
fi

# ---------------------------------------------------------------------------
# Linux
# ---------------------------------------------------------------------------

if [ "$OS" = "Linux" ]; then
  case "$RAW_ARCH" in
    x86_64|amd64)
      ARCH_DEB='(amd64|x86_64)'
      ARCH_RPM='(x86_64|amd64)'
      ARCH_APP='(amd64|x86_64)'
      ;;
    aarch64|arm64)
      ARCH_DEB='(arm64|aarch64)'
      ARCH_RPM='(aarch64|arm64)'
      ARCH_APP='(aarch64|arm64)'
      ;;
    *)
      die "unsupported architecture: $RAW_ARCH"
      ;;
  esac

  ID_LIKE=""
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    ID_LIKE=" ${ID:-} ${ID_LIKE:-} "
  fi

  FORMAT="$(printf '%s' "$FORMAT" | tr 'A-Z' 'a-z')"
  case "$FORMAT" in
    auto)
      if [ "$MODE" = "user" ]; then
        FORMAT="appimage"
      else
        case "$ID_LIKE" in
          *debian*|*ubuntu*) FORMAT="deb" ;;
          *fedora*|*rhel*|*centos*|*suse*) FORMAT="rpm" ;;
          *) FORMAT="appimage" ;;
        esac
      fi
      ;;
    deb|rpm|appimage) ;;
    *) die "invalid --format value: $FORMAT (expected auto, deb, rpm or appimage)" ;;
  esac

  if [ "$MODE" = "user" ] && [ "$FORMAT" != "appimage" ]; then
    echo "Note: --user installs as an AppImage (system packages need root)." >&2
    FORMAT="appimage"
  fi

  case "$FORMAT" in
    deb)
      pick_asset ".*${ARCH_DEB}.*\\.deb\$" ||
        pick_asset '.*\.deb$' ||
        die "no .deb package found for $RAW_ARCH in release $VERSION"
      DEST="$TMP/$ASSET_NAME"
      download_asset "$ASSET_NAME" "$ASSET_URL" "$DEST"
      if command -v apt-get >/dev/null 2>&1; then
        run_privileged apt-get install -y "$DEST"
      elif command -v apt >/dev/null 2>&1; then
        run_privileged apt install -y "$DEST"
      elif command -v dpkg >/dev/null 2>&1; then
        run_privileged dpkg -i "$DEST" || run_privileged apt-get -f install -y || true
      else
        die "apt/dpkg not found; download $ASSET_NAME and install it manually"
      fi
      echo "Installed Yttrium (including the 'ytt' CLI). Launch Yttrium from your app menu or run 'ytt'."
      ;;

    rpm)
      pick_asset ".*${ARCH_RPM}.*\\.rpm\$" ||
        pick_asset '.*\.rpm$' ||
        die "no .rpm package found for $RAW_ARCH in release $VERSION"
      DEST="$TMP/$ASSET_NAME"
      download_asset "$ASSET_NAME" "$ASSET_URL" "$DEST"
      if command -v dnf >/dev/null 2>&1; then
        run_privileged dnf install -y "$DEST"
      elif command -v yum >/dev/null 2>&1; then
        run_privileged yum install -y "$DEST"
      elif command -v zypper >/dev/null 2>&1; then
        run_privileged zypper --non-interactive install "$DEST"
      elif command -v rpm >/dev/null 2>&1; then
        run_privileged rpm -Uvh "$DEST"
      else
        die "dnf/yum/zypper/rpm not found; download $ASSET_NAME and install it manually"
      fi
      echo "Installed Yttrium (including the 'ytt' CLI). Launch Yttrium from your app menu or run 'ytt'."
      ;;

    appimage)
      pick_asset ".*${ARCH_APP}.*\\.appimage\$" ||
        pick_asset '.*\.appimage$' ||
        die "no AppImage found for $RAW_ARCH in release $VERSION"
      DEST="$TMP/$ASSET_NAME"
      download_asset "$ASSET_NAME" "$ASSET_URL" "$DEST"

      APP_DIR="$HOME/.local/opt/yttrium"
      BIN_DIR="$HOME/.local/bin"
      APPIMAGE="$APP_DIR/Yttrium.AppImage"
      mkdir -p "$APP_DIR" "$BIN_DIR" "$HOME/.local/share/applications" \
        "$HOME/.local/share/icons/hicolor/128x128/apps"
      cp "$DEST" "$APPIMAGE"
      chmod 755 "$APPIMAGE"

      cat > "$BIN_DIR/ytt" <<'YTT_WRAPPER'
#!/bin/sh
# Open a folder in Yttrium (AppImage install).
set -eu
app="__YTTRIUM_APPIMAGE__"
case "${1:-}" in
  -h|--help)
    echo "Usage: ytt [folder]"
    exit 0
    ;;
esac
if [ "$#" -gt 1 ]; then
  echo "ytt: too many arguments (expected at most one folder)" >&2
  exit 2
fi
folder="${1:-.}"
case "$folder" in
  "~") folder="$HOME" ;;
  "~/"*) folder="$HOME/${folder#??}" ;;
esac
if [ ! -d "$folder" ]; then
  echo "ytt: not a folder: $folder" >&2
  exit 1
fi
abs="$(cd "$folder" && pwd -P)"
if [ -z "${APPIMAGE_EXTRACT_AND_RUN:-}" ] && [ ! -e /dev/fuse ]; then
  export APPIMAGE_EXTRACT_AND_RUN=1
fi
exec "$app" --open-folder "$abs"
YTT_WRAPPER
      # Replace placeholder safely (| delimiter; escape & and \ in path for sed).
      escaped_app="$(printf '%s' "$APPIMAGE" | sed -e 's/[\\&|]/\\&/g')"
      sed "s|__YTTRIUM_APPIMAGE__|$escaped_app|g" "$BIN_DIR/ytt" > "$BIN_DIR/ytt.tmp.$$"
      chmod 755 "$BIN_DIR/ytt.tmp.$$"
      mv -f "$BIN_DIR/ytt.tmp.$$" "$BIN_DIR/ytt"

      cat > "$HOME/.local/share/applications/yttrium.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Yttrium
Comment=A tiny markdown knowledge system
Exec=$APPIMAGE %F
Icon=yttrium
Terminal=false
Categories=Office;TextEditor;
StartupWMClass=Yttrium
EOF

      # Optional icon from the release (uploaded by the release workflow).
      if pick_asset '^icon\.png$'; then
        ICON_TMP="$TMP/icon.png"
        if fetch_url "$ASSET_URL" "$ICON_TMP"; then
          verify_asset "$ASSET_NAME" "$ICON_TMP" || true
          cp "$ICON_TMP" "$HOME/.local/share/icons/hicolor/128x128/apps/yttrium.png"
        fi
      fi
      if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
      fi

      echo "Installed Yttrium to $APPIMAGE"
      echo "Installed CLI wrapper to $BIN_DIR/ytt"
      case ":${PATH:-}:" in
        *":$BIN_DIR:"*) ;;
        *) echo "Note: $BIN_DIR is not in your PATH — add it to run 'ytt' from any terminal." ;;
      esac
      if [ ! -e /dev/fuse ]; then
        echo "Note: /dev/fuse was not found; ytt uses AppImage extract-and-run mode automatically."
        echo "      For direct desktop launching you may need libfuse2 (or run the AppImage with APPIMAGE_EXTRACT_AND_RUN=1)."
      fi
      ;;
  esac
  exit 0
fi

# ---------------------------------------------------------------------------
# macOS
# ---------------------------------------------------------------------------

case "$RAW_ARCH" in
  arm64|aarch64)
    ARCH_DMG='(universal|arm64|aarch64)'
    ;;
  x86_64|amd64)
    ARCH_DMG='(universal|x86_64|x64|intel)'
    ;;
  *)
    die "unsupported architecture: $RAW_ARCH"
    ;;
esac

pick_asset ".*${ARCH_DMG}.*\\.dmg\$" ||
  pick_asset '.*\.dmg$' ||
  die "no macOS .dmg found for $RAW_ARCH in release $VERSION"
DMG="$TMP/$ASSET_NAME"
download_asset "$ASSET_NAME" "$ASSET_URL" "$DMG"

command -v hdiutil >/dev/null 2>&1 || die "hdiutil not found; cannot mount $ASSET_NAME"
command -v ditto >/dev/null 2>&1 || die "ditto not found; cannot install Yttrium.app"

MOUNT_DIR="$TMP/mnt"
mkdir -p "$MOUNT_DIR"
hdiutil attach "$DMG" -nobrowse -quiet -mountpoint "$MOUNT_DIR"

SRC_APP="$MOUNT_DIR/Yttrium.app"
if [ ! -d "$SRC_APP" ]; then
  SRC_APP="$(find "$MOUNT_DIR" -maxdepth 1 -name '*.app' -type d | head -n 1 || true)"
fi
[ -n "$SRC_APP" ] && [ -d "$SRC_APP" ] || die "could not find Yttrium.app inside $ASSET_NAME"

USE_SUDO=0
if [ "$MODE" = "user" ]; then
  APP_DEST="$HOME/Applications/Yttrium.app"
  CLI_DIR="$HOME/.local/bin"
elif [ "$(id -u)" = "0" ]; then
  APP_DEST="/Applications/Yttrium.app"
  CLI_DIR="/usr/local/bin"
elif [ -w /Applications ] && [ -w /usr/local/bin ]; then
  APP_DEST="/Applications/Yttrium.app"
  CLI_DIR="/usr/local/bin"
else
  # Prefer a normal system install via sudo. Note that with `curl ... | sh`,
  # stdin is the script pipe and not a TTY, so check for a controlling terminal
  # instead of testing [ -t 0 ]; sudo itself prompts on /dev/tty.
  if command -v sudo >/dev/null 2>&1 && [ -r /dev/tty ] && [ -w /dev/tty ] && sudo -v; then
    USE_SUDO=1
    APP_DEST="/Applications/Yttrium.app"
    CLI_DIR="/usr/local/bin"
  else
    echo "Note: could not get administrator privileges (or /Applications is not writable); installing for your user in ~/Applications instead." >&2
    echo "      Run 'sudo sh install.sh' or './install.sh --user' if you want a different location." >&2
    APP_DEST="$HOME/Applications/Yttrium.app"
    CLI_DIR="$HOME/.local/bin"
  fi
fi

if [ "$USE_SUDO" = 1 ]; then
  sudo mkdir -p "$(dirname "$APP_DEST")" "$CLI_DIR"
  sudo rm -rf "$APP_DEST"
  sudo ditto "$SRC_APP" "$APP_DEST"
  if [ -f "$APP_DEST/Contents/Resources/ytt" ]; then
    sudo cp "$APP_DEST/Contents/Resources/ytt" "$CLI_DIR/ytt"
    sudo chmod 755 "$CLI_DIR/ytt"
  fi
else
  mkdir -p "$(dirname "$APP_DEST")" "$CLI_DIR"
  rm -rf "$APP_DEST"
  ditto "$SRC_APP" "$APP_DEST"
  if [ -f "$APP_DEST/Contents/Resources/ytt" ]; then
    cp "$APP_DEST/Contents/Resources/ytt" "$CLI_DIR/ytt"
    chmod 755 "$CLI_DIR/ytt"
  fi
fi

# The app is ad-hoc signed (not notarized); clear the download quarantine flag so
# Gatekeeper does not block an app the user explicitly installed.
xattr -dr com.apple.quarantine "$APP_DEST" >/dev/null 2>&1 || true

hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
MOUNT_DIR=""

echo "Installed Yttrium to $APP_DEST"
echo "Installed CLI to $CLI_DIR/ytt"
case ":${PATH:-}:" in
  *":$CLI_DIR:"*) ;;
  *) echo "Note: $CLI_DIR is not in your PATH — add it to run 'ytt' from any terminal." ;;
esac
echo "Run 'open \"$APP_DEST\"' or 'ytt <folder>' to get started."
