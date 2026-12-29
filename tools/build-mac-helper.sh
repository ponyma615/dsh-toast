#!/bin/zsh
# Rebuild the macOS notification helper and its app icon for the current architecture.
# Set ARCHS="arm64 x86_64" explicitly on a full Xcode installation to build a universal app.
# Requires the Xcode Command Line Tools (swiftc, sips, iconutil, codesign, lipo).
set -euo pipefail

ROOT="${0:A:h:h}"
APP="$ROOT/helper-mac/bin/DshMacToast.app"
SDK="$(xcrun --show-sdk-path)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/dsh-mac-toast-build.XXXXXX")"
BUILT="$TMP/DshMacToast.app"
MACOS_DIR="$BUILT/Contents/MacOS"
RESOURCES_DIR="$BUILT/Contents/Resources"
trap 'rm -rf "$TMP"' EXIT

# Build/sign in TMPDIR first: files under Documents can receive file-provider xattrs while
# signing, which makes codesign reject the bundle. The runtime copy clears those xattrs.
mkdir -p "$MACOS_DIR" "$RESOURCES_DIR" "$TMP/AppIcon.iconset"
cp "$ROOT/helper-mac/Info.plist" "$BUILT/Contents/Info.plist"

# The plugin icon is 36x36; the .icns is the same artwork on a warm blue macOS app tile.
sips -s format png "$ROOT/helper-mac/AppIcon.svg" --out "$TMP/icon-1024.png" >/dev/null
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$TMP/icon-1024.png" --out "$TMP/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$TMP/icon-1024.png" --out "$TMP/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$TMP/AppIcon.iconset" -o "$RESOURCES_DIR/AppIcon.icns"

ARCHS="${ARCHS:-$(uname -m)}"
SLICES=()
for arch in ${=ARCHS}; do
  slice="$TMP/DshMacToast-$arch"
  echo "Compiling helper for $arch..."
  swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" -sdk "$SDK" \
    -framework AppKit -framework UserNotifications -framework CoreGraphics \
    -o "$slice" \
    "$ROOT/helper-mac/src/Protocol.swift" \
    "$ROOT/helper-mac/src/Foreground.swift" \
    "$ROOT/helper-mac/src/AppController.swift" \
    "$ROOT/helper-mac/src/main.swift"
  SLICES+=("$slice")
done

if (( ${#SLICES[@]} == 1 )); then
  cp "${SLICES[1]}" "$MACOS_DIR/DshMacToast"
else
  lipo -create "${SLICES[@]}" -output "$MACOS_DIR/DshMacToast"
fi
chmod 755 "$MACOS_DIR/DshMacToast"

# Ad-hoc signing is sufficient for a locally built helper. Notification permission is tied
# to this bundle identifier, so a rebuilt helper keeps its row in System Settings.
xattr -cr "$BUILT"
codesign --force --deep --sign - --identifier local.dsh.mac-toast "$BUILT"
codesign --verify --deep --strict "$BUILT"

rm -rf "$APP"
mkdir -p "$(dirname "$APP")"
cp -R "$BUILT" "$APP"
xattr -cr "$APP" 2>/dev/null || true
echo "Built $APP"
lipo -archs "$APP/Contents/MacOS/DshMacToast"
