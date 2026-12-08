$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$upstream = Join-Path $repository 'modules/KuroCat-5.2.2'
$target = Join-Path $repository 'modules/SevenPaws/vendor/kurocat'
$patch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.2-box.patch'

New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -LiteralPath (Join-Path $upstream 'src'), (Join-Path $upstream 'locales') -Destination $target -Recurse -Force
# Apply only to the generated copy. Checking the patch before writing any changes makes
# an upstream source mismatch fail preparation instead of silently omitting Box features.
Push-Location $target
try {
    & git apply --check --unsafe-paths $patch
    if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Box patch does not match the pinned source.' }
    & git apply --unsafe-paths $patch
    if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Box patch could not be applied.' }
} finally { Pop-Location }

& node (Join-Path $PSScriptRoot 'adapt-seven-paws-plaza-522.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Plaza adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-community-accessories.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 community accessory adaptation failed.' }

foreach ($file in @('LICENSE', 'NOTICE.md', 'BOX-UPSTREAM.json')) {
    Copy-Item -LiteralPath (Join-Path $repository "modules/SevenPaws/vendor/pixelfx/$file") -Destination (Join-Path $repository "src/DeskBox/Assets/SevenPaws/PixelFX-$file") -Force
}
Copy-Item -LiteralPath (Join-Path $upstream 'LICENSE') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $upstream 'BOX-UPSTREAM.json') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-UPSTREAM.json') -Force
