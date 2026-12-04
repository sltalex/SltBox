#!/usr/bin/env python3
"""Assemble a LoongArch64 old-world (ABI 1.0, glibc 2.28) GTK3 + WebKitGTK-4.0
development sysroot overlay from the official Loongnix 20 (DaoXiangHu-stable) pool.

This sysroot overlay is intentionally kept separate from Loongson GCC 8.3's built-in
libc 2.28 sysroot so libc/libstdc++/crt*.o headers and libraries never collide.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_BASE = os.environ.get("LOONGNIX_REPO_BASE", "http://pkg.loongnix.cn/loongnix").rstrip("/")
PACKAGES_URL = f"{REPO_BASE}/dists/DaoXiangHu-stable/main/binary-loongarch64/Packages.gz"

ROOT_PACKAGES = [
    "libgtk-3-dev",
    "libwebkit2gtk-4.0-dev",
]

# Skip base C runtime / compiler packages (provided by Loongson GCC 8.3's own sysroot)
# and runtime-only tools/docs/icons/introspection data not needed for cross-linking.
SKIP_EXACT = {
    "libc6",
    "libc6-dev",
    "libc-dev-bin",
    "linux-libc-dev",
    "libgcc1",
    "libgcc-8-dev",
    "libstdc++6",
    "libstdc++-8-dev",
    "gcc",
    "g++",
    "cpp",
    "binutils",
    "pkg-config",
    "perl",
    "perl-base",
    "perl-modules-5.28",
    "python",
    "python3",
    "python3-minimal",
    "bash",
    "dash",
    "sh",
    "coreutils",
    "dpkg",
    "debconf",
    "tar",
    "gzip",
    "sed",
    "grep",
    "findutils",
    "base-files",
    "base-passwd",
    "init-system-helpers",
    "lsb-base",
    "adwaita-icon-theme",
    "hicolor-icon-theme",
    "gtk-update-icon-cache",
    "libgtk-3-bin",
    "libgtk-3-common",
    "libglib2.0-bin",
    "libglib2.0-data",
    "libgdk-pixbuf2.0-bin",
    "libgdk-pixbuf2.0-common",
    "dconf-gsettings-backend",
    "fonts-dejavu-core",
    "ucf",
    "sensible-utils",
    "multiarch-support",
    "tzdata",
    "ca-certificates",
    "openssl",
    "xdg-user-dirs",
    "libwebkit2gtk-4.0-doc",
    "libgtk-3-doc",
    "libglib2.0-doc",
}

SKIP_PREFIXES = (
    "gir1.2-",
    "gobject-introspection",
    "python",
    "perl",
    "fonts-",
    "x11-common",
    "llvm-",
    "libllvm",
    "clang-",
    "libclang",
    "gcc-",
    "g++-",
    "cpp-",
    "binutils-",
    "mesa-vulkan",
    "libgl1-mesa-dri",
)


def want_pkg(name: str) -> bool:
    if name in SKIP_EXACT:
        return False
    return not any(name.startswith(prefix) for prefix in SKIP_PREFIXES)


def fetch_bytes(url: str, retries: int = 5, timeout: int = 45) -> bytes:
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "KuroCat-CI/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as err:  # noqa: BLE001
            last_err = err
            if attempt < retries:
                time.sleep(min(2 * attempt, 10))
    raise RuntimeError(f"Failed to download {url}: {last_err}")


def parse_packages_index(raw: str) -> tuple[dict[str, dict[str, str]], dict[str, str]]:
    pkgs: dict[str, dict[str, str]] = {}
    provides: dict[str, str] = {}
    for stanza in raw.split("\n\n"):
        if not stanza.strip():
            continue
        fields: dict[str, str] = {}
        for line in stanza.splitlines():
            if ": " in line and not line.startswith(" "):
                k, v = line.split(": ", 1)
                fields[k] = v
        name = fields.get("Package")
        if not name:
            continue
        pkgs[name] = fields
        for item in fields.get("Provides", "").split(","):
            parts = item.strip().split()
            if parts:
                provides.setdefault(parts[0], name)
    return pkgs, provides


def resolve_closure(
    pkgs: dict[str, dict[str, str]],
    provides: dict[str, str],
    roots: list[str],
) -> list[dict[str, str]]:
    queue = list(roots)
    seen: set[str] = set()
    selected: list[dict[str, str]] = []

    while queue:
        name = queue.pop(0)
        if name not in pkgs and name in provides:
            name = provides[name]
        if name in seen or name not in pkgs or not want_pkg(name):
            continue
        seen.add(name)
        meta = pkgs[name]
        selected.append(meta)

        dep_fields = [meta.get("Pre-Depends", ""), meta.get("Depends", "")]
        for deps in dep_fields:
            for group in deps.split(","):
                group = group.strip()
                if not group:
                    continue
                alts = [
                    alt.strip().split()[0].split(":")[0]
                    for alt in group.split("|")
                    if alt.strip()
                ]
                for alt in alts:
                    target = alt if alt in pkgs else provides.get(alt)
                    if target and target not in seen and want_pkg(target):
                        queue.append(target)
                        break

    return selected


def download_deb(meta: dict[str, str], deb_dir: Path) -> Path:
    rel = meta["Filename"]
    dest = deb_dir / os.path.basename(rel)
    expected_size = int(meta.get("Size", "0") or "0")
    if dest.is_file() and expected_size > 0 and dest.stat().st_size == expected_size:
        return dest

    url = f"{REPO_BASE}/{rel.lstrip('/')}"
    data = fetch_bytes(url)
    if expected_size > 0 and len(data) != expected_size:
        raise RuntimeError(
            f"Size mismatch for {dest.name}: got {len(data)}, expected {expected_size}"
        )
    tmp = dest.with_suffix(".deb.part")
    tmp.write_bytes(data)
    tmp.replace(dest)
    return dest


def fix_sysroot_symlinks_and_ldscripts(sysroot: Path) -> tuple[int, int]:
    fixed_links = 0
    fixed_scripts = 0

    for root, dirs, files in os.walk(sysroot):
        root_path = Path(root)
        for name in list(dirs) + list(files):
            p = root_path / name
            if p.is_symlink():
                target = os.readlink(p)
                if target.startswith("/"):
                    abs_in_sysroot = sysroot / target.lstrip("/")
                    rel_target = os.path.relpath(abs_in_sysroot, p.parent)
                    p.unlink()
                    p.symlink_to(rel_target)
                    fixed_links += 1
            elif p.is_file() and (name.endswith(".so") or ".so." in name):
                try:
                    size = p.stat().st_size
                    if 0 < size <= 4096:
                        raw = p.read_bytes()
                        if not raw.startswith(b"\x7fELF") and (
                            b"GROUP" in raw or b"INPUT" in raw
                        ):
                            text = raw.decode("utf-8", errors="ignore")
                            sysroot_str = str(sysroot)

                            def repl(match: re.Match[str]) -> str:
                                path_token = match.group(0)
                                if path_token.startswith(sysroot_str):
                                    return path_token
                                return f"{sysroot_str}{path_token}"

                            updated = re.sub(
                                r"/(?:usr/)?lib[^\s(),;\"']*",
                                repl,
                                text,
                            )
                            if updated != text:
                                p.write_text(updated, encoding="utf-8")
                                fixed_scripts += 1
                except OSError:
                    pass

    return fixed_links, fixed_scripts


def verify_pkg_config(sysroot: Path) -> None:
    env = os.environ.copy()
    env["PKG_CONFIG_ALLOW_CROSS"] = "1"
    env["PKG_CONFIG_ALLOW_SYSTEM_CFLAGS"] = "1"
    env["PKG_CONFIG_ALLOW_SYSTEM_LIBS"] = "1"
    env["PKG_CONFIG_SYSROOT_DIR"] = str(sysroot)
    env["PKG_CONFIG_LIBDIR"] = (
        f"{sysroot}/usr/lib/loongarch64-linux-gnu/pkgconfig:{sysroot}/usr/share/pkgconfig"
    )
    for mod in ("gtk+-3.0", "webkit2gtk-4.0"):
        ver = subprocess.check_output(
            ["pkg-config", "--modversion", mod], env=env, text=True
        ).strip()
        subprocess.check_output(
            ["pkg-config", "--cflags", "--libs", mod], env=env, text=True
        )
        print(f"  pkg-config {mod} => {ver} (--cflags --libs OK)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sysroot", required=True, help="Output sysroot overlay directory")
    parser.add_argument("--cache-dir", required=True, help="Cache directory for index and .deb files")
    parser.add_argument("--jobs", type=int, default=8, help="Parallel download workers")
    parser.add_argument("--dry-run", action="store_true", help="Resolve packages without extracting")
    args = parser.parse_args()

    sysroot = Path(args.sysroot).resolve()
    cache_dir = Path(args.cache_dir).resolve()
    deb_dir = cache_dir / "debs"
    index_gz = cache_dir / "Packages.gz"
    marker = sysroot / ".kurocat-loongarch64-abi1-sysroot-v3"

    if marker.is_file() and not args.dry_run:
        print(f"==> Reusing cached LoongArch64 ABI 1.0 sysroot at {sysroot}")
        verify_pkg_config(sysroot)
        return 0

    cache_dir.mkdir(parents=True, exist_ok=True)
    deb_dir.mkdir(parents=True, exist_ok=True)

    if index_gz.is_file() and index_gz.stat().st_size > 1_000_000:
        print(f"==> Using cached Loongnix Packages.gz ({index_gz})")
        gz_bytes = index_gz.read_bytes()
    else:
        print(f"==> Downloading {PACKAGES_URL}")
        gz_bytes = fetch_bytes(PACKAGES_URL)
        index_gz.write_bytes(gz_bytes)

    raw_index = gzip.decompress(gz_bytes).decode("utf-8", errors="replace")
    pkgs, provides = parse_packages_index(raw_index)
    selected = resolve_closure(pkgs, provides, ROOT_PACKAGES)

    total_bytes = sum(int(m.get("Size", "0") or "0") for m in selected)
    print(
        f"==> Resolved {len(selected)} Loongnix 20 ABI 1.0 packages "
        f"({total_bytes / (1024 * 1024):.1f} MB)"
    )

    missing_required = [
        req
        for req in ("libgtk-3-dev", "libgtk-3-0", "libwebkit2gtk-4.0-dev", "libwebkit2gtk-4.0-37")
        if all(m["Package"] != req for m in selected)
    ]
    if missing_required:
        print(f"ERROR: Missing required packages: {missing_required}", file=sys.stderr)
        return 1

    if args.dry_run:
        return 0

    print(f"==> Downloading .deb packages with {args.jobs} workers ...")
    deb_paths: list[Path] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
        futures = [pool.submit(download_deb, meta, deb_dir) for meta in selected]
        for fut in concurrent.futures.as_completed(futures):
            deb_paths.append(fut.result())

    if sysroot.exists():
        shutil.rmtree(sysroot)
    sysroot.mkdir(parents=True, exist_ok=True)

    print(f"==> Extracting {len(deb_paths)} .deb packages into {sysroot} ...")
    for deb in sorted(deb_paths):
        subprocess.run(["dpkg-deb", "-x", str(deb), str(sysroot)], check=True)

    fixed_links, fixed_scripts = fix_sysroot_symlinks_and_ldscripts(sysroot)
    print(
        f"==> Rewrote {fixed_links} absolute symlinks and {fixed_scripts} GNU ld scripts"
    )

    verify_pkg_config(sysroot)
    marker.write_text("ok\n", encoding="utf-8")
    print(f"==> Sysroot ready: {sysroot}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
