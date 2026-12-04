#!/usr/bin/env bash
# Cross-compile, ABI-verify, and package KuroCat for LoongArch64 old-world (ABI 1.0):
#   - UnionTech OS (UOS) 20 on Loongson 3A5000 / 3A6000
#   - KylinOS V10 SP1 (LoongArch64 edition)
#   - Loongnix 20 (DaoXiangHu-stable)
#
# Target ABI contract:
#   ELF Machine:  LoongArch (64-bit LSB)
#   Interpreter:  /lib64/ld.so.1 (old-world ABI 1.0, NOT /lib64/ld-linux-loongarch-lp64d.so.1)
#   ELF Flags:    ABI v0 (no OBJ-v1 flag)
#   Max GLIBC:    <= 2.28
#   GUI Stack:    GTK 3 (libgtk-3-0) + WebKitGTK 4.0 (libwebkit2gtk-4.0-37, libsoup 2)
#
# Usage:
#   scripts/build-loongarch64-uos20.sh [release_tag]
#   KUROCAT_LOONG_BIN=/path/to/KuroCat scripts/build-loongarch64-uos20.sh [release_tag]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PKG_VER="$(node -p "require('./package.json').version" 2>/dev/null || grep -m1 '^version' src-kylin/Cargo.toml | cut -d'"' -f2)"
TAG="${1:-v${PKG_VER}}"
OUT_DIR="${KUROCAT_LOONG_OUT_DIR:-$ROOT_DIR}"

# Pinned public Loongson / Loongnix ABI 1.0 toolchain downloads
RUST_VER="${LOONG_RUST_VER:-1.99.0}"
RUST_DATE="${LOONG_RUST_DATE:-2026-10-09}"
GCC_NAME="${LOONG_GCC_NAME:-loongson-gnu-toolchain-8.3-x86_64-loongarch64-linux-gnu-rc1.6}"

GCC_URL="${LOONG_GCC_URL:-https://ftp.loongnix.cn/toolchain/gcc/release/loongarch/gcc8/${GCC_NAME}.tar.xz}"
RUST_HOST_URL="${LOONG_RUST_HOST_URL:-https://rust-lang.loongnix.cn/dist/${RUST_VER}/${RUST_DATE}/rust-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz}"
RUST_STD_URL="${LOONG_RUST_STD_URL:-https://rust-lang.loongnix.cn/dist/${RUST_VER}/${RUST_DATE}/rust-std-${RUST_VER}-loongarch64-unknown-linux-gnu.tar.xz}"
OFFICIAL_CARGO_URL="${LOONG_OFFICIAL_CARGO_URL:-https://static.rust-lang.org/dist/cargo-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz}"

CACHE_DIR="${KUROCAT_LOONG_CACHE:-$ROOT_DIR/.cache/loongarch64-abi1}"
DL_DIR="$CACHE_DIR/dl"
GCC_DIR="$CACHE_DIR/gcc"
RUST_DIR="$CACHE_DIR/rust"
HOSTBIN_DIR="$CACHE_DIR/hostbin"
SYSROOT_DIR="$CACHE_DIR/sysroot"

download_file() {
  local url="$1"
  local dest="$2"
  if [[ -s "$dest" ]]; then
    echo "==> Using cached $(basename "$dest")"
    return 0
  fi
  echo "==> Downloading $url"
  local tmp="${dest}.part"
  rm -f "$tmp"
  for attempt in 1 2 3 4 5; do
    if curl -fL --retry 4 --retry-delay 5 --connect-timeout 30 -o "$tmp" "$url"; then
      mv "$tmp" "$dest"
      return 0
    fi
    echo "    attempt $attempt failed, retrying..." >&2
    sleep $((attempt * 5))
  done
  echo "ERROR: failed to download $url" >&2
  return 1
}

ensure_toolchains() {
  mkdir -p "$DL_DIR" "$HOSTBIN_DIR"

  # 1. Loongson GCC 8.3 old-world cross toolchain (binutils 2.31 + glibc 2.28)
  if [[ ! -x "$GCC_DIR/bin/loongarch64-linux-gnu-gcc" ]]; then
    download_file "$GCC_URL" "$DL_DIR/${GCC_NAME}.tar.xz"
    echo "==> Extracting Loongson GCC 8.3 ABI 1.0 toolchain"
    rm -rf "$GCC_DIR" "$CACHE_DIR/gcc-extract"
    mkdir -p "$CACHE_DIR/gcc-extract"
    tar -C "$CACHE_DIR/gcc-extract" -xf "$DL_DIR/${GCC_NAME}.tar.xz"
    local top
    top="$(find "$CACHE_DIR/gcc-extract" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
    mv "$top" "$GCC_DIR"
    rm -rf "$CACHE_DIR/gcc-extract"
  fi
  "$GCC_DIR/bin/loongarch64-linux-gnu-gcc" --version | head -n 1

  # 2. Loongnix Rust x86_64 host + loongarch64 ABI 1.0 rust-std
  if [[ ! -x "$RUST_DIR/bin/rustc" ]] || [[ ! -d "$RUST_DIR/lib/rustlib/loongarch64-unknown-linux-gnu" ]]; then
    download_file "$RUST_HOST_URL" "$DL_DIR/rust-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz"
    download_file "$RUST_STD_URL" "$DL_DIR/rust-std-${RUST_VER}-loongarch64-unknown-linux-gnu.tar.xz"
    echo "==> Installing Loongnix Rust ${RUST_VER} (x86_64 host + ABI 1.0 loongarch64 std)"
    rm -rf "$RUST_DIR" "$CACHE_DIR/rust-extract"
    mkdir -p "$CACHE_DIR/rust-extract"
    tar -C "$CACHE_DIR/rust-extract" -xf "$DL_DIR/rust-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz"
    tar -C "$CACHE_DIR/rust-extract" -xf "$DL_DIR/rust-std-${RUST_VER}-loongarch64-unknown-linux-gnu.tar.xz"
    local host_dir std_dir
    host_dir="$(find "$CACHE_DIR/rust-extract" -maxdepth 1 -type d -name 'rust-*-x86_64-unknown-linux-gnu' | head -n 1)"
    std_dir="$(find "$CACHE_DIR/rust-extract" -maxdepth 1 -type d -name 'rust-std-*-loongarch64-unknown-linux-gnu' | head -n 1)"
    "$host_dir/install.sh" --prefix="$RUST_DIR" --disable-ldconfig
    "$std_dir/install.sh" --prefix="$RUST_DIR" --disable-ldconfig
    rm -rf "$CACHE_DIR/rust-extract"
  fi
  "$RUST_DIR/bin/rustc" -vV

  # 3. Host cc/c++ wrapper: strip -fuse-ld=lld/mold so host build.rs & proc-macros link with system ld.bfd
  cat > "$HOSTBIN_DIR/cc" <<'EOF'
#!/usr/bin/env bash
args=()
for a in "$@"; do
  case "$a" in
    -fuse-ld=lld|-fuse-ld=mold) ;;
    *) args+=("$a") ;;
  esac
done
exec /usr/bin/cc "${args[@]}"
EOF
  cat > "$HOSTBIN_DIR/c++" <<'EOF'
#!/usr/bin/env bash
args=()
for a in "$@"; do
  case "$a" in
    -fuse-ld=lld|-fuse-ld=mold) ;;
    *) args+=("$a") ;;
  esac
done
exec /usr/bin/c++ "${args[@]}"
EOF
  chmod +x "$HOSTBIN_DIR/cc" "$HOSTBIN_DIR/c++"

  # 4. Upstream official cargo (Loongnix cargo hardcodes crates-io-loongnix which can lag or EOF in CI)
  if [[ "${USE_LOONGNIX_CRATES:-0}" != "1" ]]; then
    if [[ ! -x "$HOSTBIN_DIR/cargo" ]] || grep -aFq 'crates-io-loongnix' "$HOSTBIN_DIR/cargo"; then
      download_file "$OFFICIAL_CARGO_URL" "$DL_DIR/official-cargo-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz"
      echo "==> Installing official cargo ${RUST_VER} into hostbin"
      rm -rf "$CACHE_DIR/cargo-extract"
      mkdir -p "$CACHE_DIR/cargo-extract"
      tar -C "$CACHE_DIR/cargo-extract" -xf "$DL_DIR/official-cargo-${RUST_VER}-x86_64-unknown-linux-gnu.tar.xz"
      local cargo_path
      cargo_path="$(find "$CACHE_DIR/cargo-extract" -type f -path '*/bin/cargo' | head -n 1)"
      cp "$cargo_path" "$HOSTBIN_DIR/cargo"
      chmod +x "$HOSTBIN_DIR/cargo"
      rm -rf "$CACHE_DIR/cargo-extract"
    fi
    "$HOSTBIN_DIR/cargo" --version
  fi

  # 5. Loongnix 20 ABI 1.0 GTK3 + WebKitGTK-4.0 sysroot overlay
  python3 "$ROOT_DIR/scripts/build-loongarch64-abi1-sysroot.py" \
    --sysroot "$SYSROOT_DIR" \
    --cache-dir "$CACHE_DIR/sysroot-cache"
}

cross_build_binary() {
  if [[ ! -d "$ROOT_DIR/dist" ]] || [[ ! -f "$ROOT_DIR/dist/index.html" ]]; then
    echo "ERROR: dist/ not found. Run 'npm run build:linux' first!" >&2
    exit 1
  fi

  ensure_toolchains

  echo "=== [1/4] Cross-compile KuroCat (src-kylin) for loongarch64-unknown-linux-gnu (ABI 1.0) ==="
  export PATH="$HOSTBIN_DIR:$RUST_DIR/bin:$GCC_DIR/bin:$PATH"
  unset RUSTUP_TOOLCHAIN || true

  export CC="$HOSTBIN_DIR/cc"
  export CXX="$HOSTBIN_DIR/c++"
  export CARGO_TARGET_LOONGARCH64_UNKNOWN_LINUX_GNU_LINKER="$GCC_DIR/bin/loongarch64-linux-gnu-gcc"
  export CC_loongarch64_unknown_linux_gnu="$GCC_DIR/bin/loongarch64-linux-gnu-gcc"
  export CXX_loongarch64_unknown_linux_gnu="$GCC_DIR/bin/loongarch64-linux-gnu-g++"
  export AR_loongarch64_unknown_linux_gnu="$GCC_DIR/bin/loongarch64-linux-gnu-ar"
  export CFLAGS_loongarch64_unknown_linux_gnu="-O2"

  export PKG_CONFIG_ALLOW_CROSS=1
  export PKG_CONFIG_ALLOW_SYSTEM_CFLAGS=1
  export PKG_CONFIG_ALLOW_SYSTEM_LIBS=1
  export PKG_CONFIG_SYSROOT_DIR="$SYSROOT_DIR"
  export PKG_CONFIG_LIBDIR="$SYSROOT_DIR/usr/lib/loongarch64-linux-gnu/pkgconfig:$SYSROOT_DIR/usr/share/pkgconfig"

  export RUSTFLAGS="${RUSTFLAGS:-} \
    -C link-arg=-Wl,--as-needed \
    -C link-arg=-L$SYSROOT_DIR/usr/lib/loongarch64-linux-gnu \
    -C link-arg=-L$SYSROOT_DIR/lib/loongarch64-linux-gnu \
    -C link-arg=-Wl,-rpath-link,$SYSROOT_DIR/usr/lib/loongarch64-linux-gnu \
    -C link-arg=-Wl,-rpath-link,$SYSROOT_DIR/lib/loongarch64-linux-gnu \
    -C link-arg=-Wl,-rpath-link,$SYSROOT_DIR/usr/lib"

  # Avoid GNU ld 2.31 LTO plugin incompatibilities while keeping compact stripped release output
  export CARGO_PROFILE_RELEASE_LTO=false
  export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
  export CARGO_PROFILE_RELEASE_STRIP=false

  cargo build \
    --release \
    --manifest-path "$ROOT_DIR/src-kylin/Cargo.toml" \
    --target loongarch64-unknown-linux-gnu

  BIN_PATH="$ROOT_DIR/src-kylin/target/loongarch64-unknown-linux-gnu/release/KuroCat"
  "$GCC_DIR/bin/loongarch64-linux-gnu-strip" --strip-unneeded "$BIN_PATH"
}

verify_elf_abi1() {
  local bin="$1"
  local readelf_bin="readelf"
  if [[ -x "$GCC_DIR/bin/loongarch64-linux-gnu-readelf" ]]; then
    readelf_bin="$GCC_DIR/bin/loongarch64-linux-gnu-readelf"
  fi

  echo "=== [2/4] Verify LoongArch64 Old-World (ABI 1.0) ELF contract ==="
  local hdr
  hdr="$("$readelf_bin" -h "$bin")"
  echo "$hdr"

  if ! echo "$hdr" | grep -qiE 'LoongArch|Machine:.*258'; then
    echo "ERROR: Binary is not a LoongArch ELF!" >&2
    exit 1
  fi

  if echo "$hdr" | grep -qi 'OBJ-v1'; then
    echo "ERROR: Binary has OBJ-v1 (new-world ABI 2.0) flag; UOS 20 requires ABI 1.0 (OBJ-v0)!" >&2
    exit 1
  fi

  local interp
  interp="$("$readelf_bin" -l "$bin" | sed -n 's/.*\[Requesting program interpreter: \(.*\)\]/\1/p')"
  echo "Program interpreter: ${interp:-<none>}"
  if [[ "$interp" != "/lib64/ld.so.1" ]]; then
    echo "ERROR: Expected old-world interpreter /lib64/ld.so.1, got '${interp:-<none>}'!" >&2
    exit 1
  fi

  echo "=== Dynamic section (NEEDED / RPATH) ==="
  local dyn
  dyn="$("$readelf_bin" -d "$bin")"
  echo "$dyn" | grep -E 'NEEDED|RPATH|RUNPATH' || true

  if echo "$dyn" | grep -qE 'libwebkit2gtk-4\.1|libsoup-3\.0|libssl\.so\.3'; then
    echo "ERROR: Forbidden modern ABI library linked into UOS 20 / Kylin V10 binary!" >&2
    exit 1
  fi
  if ! echo "$dyn" | grep -q 'libwebkit2gtk-4\.0\.so\.37'; then
    echo "ERROR: Expected libwebkit2gtk-4.0.so.37 linkage not found!" >&2
    exit 1
  fi
  if ! echo "$dyn" | grep -q 'libgtk-3\.so\.0'; then
    echo "ERROR: Expected libgtk-3.so.0 linkage not found!" >&2
    exit 1
  fi
  if echo "$dyn" | grep -qE 'RPATH|RUNPATH'; then
    echo "ERROR: Unexpected RPATH/RUNPATH leaked into release binary!" >&2
    exit 1
  fi

  echo "=== Verify max GLIBC symbol <= 2.28 ==="
  local max_glibc
  max_glibc="$("$readelf_bin" -W -s "$bin" 2>/dev/null | grep -oE 'GLIBC_[0-9]+\.[0-9]+(\.[0-9]+)?' | sort -Vu | tail -n 1 || true)"
  echo "Max GLIBC required: ${max_glibc:-none}"
  if [[ -z "$max_glibc" ]]; then
    echo "ERROR: No GLIBC versioned symbols found in dynamically linked binary!" >&2
    exit 1
  fi
  local max_ver="${max_glibc#GLIBC_}"
  if ! dpkg --compare-versions "$max_ver" le "2.28"; then
    echo "ERROR: Binary requires $max_glibc (> GLIBC_2.28); incompatible with UOS 20 / Loongnix 20!" >&2
    exit 1
  fi

  echo "ABI_VERIFY_OK arch=loongarch64 interp=/lib64/ld.so.1 max_glibc=$max_glibc"
}

package_deb() {
  local bin="$1"
  echo "=== [3/4] Assemble Debian package (.deb) for UOS 20 / Kylin V10 LoongArch64 ==="
  local stage
  stage="$(mktemp -d)"

  mkdir -p \
    "$stage/DEBIAN" \
    "$stage/usr/bin" \
    "$stage/usr/share/applications" \
    "$stage/usr/share/icons/hicolor/32x32/apps" \
    "$stage/usr/share/icons/hicolor/128x128/apps" \
    "$stage/usr/share/icons/hicolor/256x256/apps"

  install -m 0755 "$bin" "$stage/usr/bin/KuroCat"
  install -m 0644 "$ROOT_DIR/src-tauri/icons/32x32.png" "$stage/usr/share/icons/hicolor/32x32/apps/kurocat.png"
  install -m 0644 "$ROOT_DIR/src-tauri/icons/128x128.png" "$stage/usr/share/icons/hicolor/128x128/apps/kurocat.png"
  install -m 0644 "$ROOT_DIR/src-tauri/icons/128x128@2x.png" "$stage/usr/share/icons/hicolor/256x256/apps/kurocat.png"

  cat > "$stage/usr/share/applications/KuroCat.desktop" <<'EOF'
[Desktop Entry]
Name=KuroCat
Name[zh_CN]=KuroCat 小黑猫
Comment=Minimalist desktop cat typing & mouse companion (UOS 20 / KylinOS V10 LoongArch64)
Comment[zh_CN]=极简轻量桌面打字伴侣猫（统信 UOS 20 / 银河麒麟 V10 龙芯版）
Exec=/usr/bin/KuroCat
Icon=kurocat
Terminal=false
Type=Application
Categories=Utility;Amusement;
StartupNotify=false
EOF
  chmod 0644 "$stage/usr/share/applications/KuroCat.desktop"

  local installed_kb
  installed_kb="$(du -sk "$stage/usr" | cut -f1)"

  cat > "$stage/DEBIAN/control" <<EOF
Package: kuro-cat-pet
Version: ${PKG_VER}
Section: utility
Priority: optional
Architecture: loongarch64
Installed-Size: ${installed_kb}
Maintainer: Kevin Hao <kurocat@kurocat.org>
Homepage: https://kurocat.org
Depends: libwebkit2gtk-4.0-37, libgtk-3-0
Recommends: libappindicator3-1 | libayatana-appindicator3-1, libxtst6
Description: KuroCat desktop cat typing & mouse companion (UOS 20 / KylinOS V10 LoongArch64)
 Native GTK3 + WebKitGTK-4.0 (old-world ABI 1.0, glibc 2.28) build tailored for
 Loongson 3A5000 / 3A6000 desktops running UnionTech OS (UOS) 20, KylinOS V10 SP1,
 and Loongnix 20.
EOF
  chmod 0644 "$stage/DEBIAN/control"

  local out_deb="$OUT_DIR/KuroCat-${TAG}-uos20-kylin-loongarch64.deb"
  mkdir -p "$OUT_DIR"
  dpkg-deb --root-owner-group --build "$stage" "$out_deb"
  rm -rf "$stage"

  echo "=== Built DEB: $out_deb ==="
  dpkg-deb -I "$out_deb"
  ls -lh "$out_deb"
}

package_portable_tarball() {
  local bin="$1"
  echo "=== [4/4] Assemble portable green archive (.tar.gz) ==="
  local stage
  stage="$(mktemp -d)"
  local bundle_name="KuroCat-${TAG}-uos20-kylin-loongarch64"
  local dst="$stage/$bundle_name"
  mkdir -p "$dst"

  install -m 0755 "$bin" "$dst/KuroCat"
  install -m 0644 "$ROOT_DIR/src-tauri/icons/128x128.png" "$dst/kurocat.png"

  cat > "$dst/run.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "--2d" ]]; then
  shift
  export KUROCAT_SOFTWARE_RENDER=1
fi

if ! ldconfig -p 2>/dev/null | grep -q 'libwebkit2gtk-4\.0\.so\.37'; then
  echo "[KuroCat] 未检测到系统组件 libwebkit2gtk-4.0-37。" >&2
  echo "[KuroCat] 若系统可联网或有内网软件源，请先执行：sudo apt install libwebkit2gtk-4.0-37" >&2
fi

exec "$DIR/KuroCat" "$@"
EOF
  chmod 0755 "$dst/run.sh"

  cat > "$dst/README-统信UOS20-龙芯使用说明.txt" <<EOF
KuroCat ${TAG} — 统信 UOS 20 / 银河麒麟 V10 / Loongnix 20（龙芯 3A5000/3A6000 旧世界 ABI 1.0 版）

官网：https://kurocat.org
开源仓库：https://github.com/qianyiai/KuroCat

一、如何运行（任选一种）
1. 安装包方式（推荐）：
   - 下载对应的 .deb 文件，终端执行：sudo dpkg -i KuroCat-${TAG}-uos20-kylin-loongarch64.deb
   - 若提示缺少依赖：sudo apt --fix-broken install
   - 安装后在「开始菜单」找到「KuroCat 小黑猫」，或终端执行 KuroCat
2. 绿色免安装方式（当前压缩包）：
   - 解压后终端进入本目录执行：./run.sh
   - 若 7A2000 集显 / 国产独显下 3D 卡顿或黑屏，可用纯 2D 轻量模式启动：./run.sh --2d

二、统信 UOS 20 单位电脑常见问题
1. 提示「无数字签名 / 无法安装」：
   - 统信 UOS 20 专业版默认开启应用签名校验。需在「控制中心 -> 通用 -> 开发者模式」开启开发者模式（内网机支持离线证书激活），并在「安全中心 -> 应用安全」开启「允许任意应用」。
2. 小猫窗口出现黑色矩形背景（不透明）：
   - 请在统信「控制中心 -> 个性化 -> 通用」中开启「窗口特效」。
3. 卸载方法（仅 .deb 安装版）：
   - sudo apt remove kuro-cat-pet
EOF
  chmod 0644 "$dst/README-统信UOS20-龙芯使用说明.txt"

  local out_tar="$OUT_DIR/KuroCat-${TAG}-uos20-kylin-loongarch64.tar.gz"
  tar -czf "$out_tar" -C "$stage" "$bundle_name"
  rm -rf "$stage"

  echo "=== Built Portable Tarball: $out_tar ==="
  ls -lh "$out_tar"
}

if [[ -n "${KUROCAT_LOONG_BIN:-}" ]]; then
  BIN_PATH="$KUROCAT_LOONG_BIN"
  if [[ ! -x "$BIN_PATH" ]]; then
    echo "ERROR: KUROCAT_LOONG_BIN not executable: $BIN_PATH" >&2
    exit 1
  fi
else
  cross_build_binary
fi

verify_elf_abi1 "$BIN_PATH"
package_deb "$BIN_PATH"
package_portable_tarball "$BIN_PATH"
