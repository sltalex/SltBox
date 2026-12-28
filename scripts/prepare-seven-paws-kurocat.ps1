$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$upstream = Join-Path $repository 'modules/KuroCat-5.2.2'
$targetDirectory = 'modules/SevenPaws/vendor/kurocat'
$target = Join-Path $repository $targetDirectory
$patch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.2-box.patch'

New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -LiteralPath (Join-Path $upstream 'src'), (Join-Path $upstream 'locales') -Destination $target -Recurse -Force
# Apply only to the generated copy. Checking the patch before writing any changes makes
# an upstream source mismatch fail preparation instead of silently omitting Box features.
& git -C $repository apply --check --directory=$targetDirectory $patch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Box patch does not match the pinned source.' }
& git -C $repository apply --directory=$targetDirectory $patch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Box patch could not be applied.' }

& node (Join-Path $PSScriptRoot 'adapt-seven-paws-plaza-522.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 Plaza adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-community-accessories.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.2 community accessory adaptation failed.' }

# Apply the selected v5.2.3 changes on top of the existing Box adapters.
$renderingPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.3-rendering-box.patch'
& git -C $repository apply --check --directory=modules/SevenPaws/vendor/kurocat $renderingPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.3 rendering patch does not match the adapted source.' }
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $renderingPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.3 rendering patch could not be applied.' }

$capturePatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.3-capture-box.patch'
$snapshotSource = Join-Path $target 'src/poseSnapshot.ts'
if (Test-Path -LiteralPath $snapshotSource -PathType Leaf) { Remove-Item -LiteralPath $snapshotSource }
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $capturePatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.3 capture patch could not be applied.' }

$companionPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.4-companion-box.patch'
$lampSource = Join-Path $target 'src/nightLamp3d.ts'
if (Test-Path -LiteralPath $lampSource -PathType Leaf) { Remove-Item -LiteralPath $lampSource }
& git -C $repository apply --check --directory=modules/SevenPaws/vendor/kurocat $companionPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.4 companion patch does not match the adapted source.' }
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $companionPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.4 companion patch could not be applied.' }

& node (Join-Path $PSScriptRoot 'adapt-seven-paws-teaser-wand.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.6 teaser wand adaptation failed.' }

$motionPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.6-motion-box.patch'
foreach ($file in @('duoSocialController.ts', 'duoSlapAudio.ts')) {
    $generated = Join-Path $target "src/visit/$file"
    if (Test-Path -LiteralPath $generated -PathType Leaf) { Remove-Item -LiteralPath $generated }
}
& git -C $repository apply --check --directory=modules/SevenPaws/vendor/kurocat $motionPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.6 motion patch does not match the adapted source.' }
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $motionPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.6 motion patch could not be applied.' }

$deskScenesPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.6-desk-scenes-box.patch'
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $deskScenesPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.6 desk scenes patch could not be applied.' }

$wandMotionPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.6-wand-3d-box.patch'
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $wandMotionPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat 5.2.6 3D wand motion patch could not be applied.' }

$partyRenderPatch = Join-Path $PSScriptRoot 'patches/kurocat-5.2.6-party-interactions-box.patch'
& git -C $repository apply --check --directory=modules/SevenPaws/vendor/kurocat $partyRenderPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat party renderer patch does not match the adapted source.' }
& git -C $repository apply --directory=modules/SevenPaws/vendor/kurocat $partyRenderPatch
if ($LASTEXITCODE -ne 0) { throw 'KuroCat party renderer patch could not be applied.' }

foreach ($file in @('LICENSE', 'NOTICE.md', 'BOX-UPSTREAM.json')) {
    Copy-Item -LiteralPath (Join-Path $repository "modules/SevenPaws/vendor/pixelfx/$file") -Destination (Join-Path $repository "src/DeskBox/Assets/SevenPaws/PixelFX-$file") -Force
}
Copy-Item -LiteralPath (Join-Path $upstream 'LICENSE') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $upstream 'BOX-UPSTREAM.json') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-UPSTREAM.json') -Force
