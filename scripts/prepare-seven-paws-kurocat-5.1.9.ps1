$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$upstream = Join-Path $repository 'modules/KuroCat'
$target = Join-Path $repository 'modules/SevenPaws/vendor/kurocat'
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -LiteralPath (Join-Path $upstream 'src'), (Join-Path $upstream 'locales') -Destination $target -Recurse -Force
# Adapt only the generated copy. Keep the pinned upstream snapshot byte-for-byte intact.
foreach ($file in @('catEngine.ts', 'catEngine3d.ts')) {
    $path = Join-Path $target "src/$file"
    $text = [IO.File]::ReadAllText($path)
    $text = $text.Replace('public showKeyBubbles = true;', 'public showKeyBubbles = true; public boxSleepSeconds = 300; public boxIdleActions = true;')
    $text = $text.Replace('const sleepAfterSec = this.embedded ? 20 : 28;', 'const sleepAfterSec = this.boxSleepSeconds > 0 ? this.boxSleepSeconds : Infinity;')
    $text = $text.Replace('const sleepAfterMs = this.embedded ? 20_000 : 28_000;', 'const sleepAfterMs = this.boxSleepSeconds > 0 ? this.boxSleepSeconds * 1000 : Infinity;')
    $text = $text.Replace('!this.dozeDoneThisIdle &&', 'this.boxIdleActions && !this.dozeDoneThisIdle &&')
    # Both periodic vignette branches use this idle gate.
    $text = $text.Replace('if (!this.idleAct &&', 'if (this.boxIdleActions && !this.idleAct &&')
    $text = $text.Replace('      !this.idleAct &&', '      this.boxIdleActions && !this.idleAct &&')
    # Shared popup textures stay alive until their last renderer is disposed.
    if ($file -eq 'catEngine3d.ts') {
        $text = $text.Replace('const spriteTexCache =', 'let boxEngineCount = 0; const spriteTexCache =')
        $text = $text.Replace('    this.desk = new KeyboardAndMouse3D(this.scene);', '    this.desk = new KeyboardAndMouse3D(this.scene); boxEngineCount++;')
        $text = $text.Replace('if (spriteTexCache.size >= MAX_POPUP_TEX_CACHE)', 'if (boxEngineCount <= 1 && spriteTexCache.size >= MAX_POPUP_TEX_CACHE)')
        $text = $text.Replace('if (this.popups.length === 0)', 'if (boxEngineCount <= 1 && this.popups.length === 0)')
        $text = $text.Replace('    disposeSpriteTexCache();', '    if (--boxEngineCount === 0) disposeSpriteTexCache();')
        $text = $text.Replace('anyMat.map?.dispose();', 'if (anyMat.map && !Array.from(spriteTexCache.values()).some(e => e.tex === anyMat.map)) anyMat.map.dispose();')
        $text = $text.Replace('public boxIdleActions = true;', 'public boxIdleActions = true; public boxLeftMouse = true;')
        $text = $text.Replace('    this.desk.deskGroup.position.y = -peek * 1.65;', '    if (!this.boxLeftMouse) this.desk.mouseGroup.position.x *= -1; this.desk.deskGroup.position.y = -peek * 1.65;')
        $text = $text.Replace('&& isLeft && mousing', '&& (isLeft === this.boxLeftMouse) && mousing')
        $text = $text.Replace('const onMouse = arm.s < 0 && mousing;', 'const onMouse = (arm.s < 0) === this.boxLeftMouse && mousing;')
        $text = $text.Replace('else if (mousing) targetShift = -0.24;', 'else if (mousing) targetShift = this.boxLeftMouse ? -0.24 : 0.24;')
        $text = $text.Replace('  public hitTestKeyAtClientPoint(', @'
  public boxHitMouse(x: number, y: number): boolean {
    const r = this.canvas.getBoundingClientRect();
    const p = this.desk.mouseTopWorld(new THREE.Vector3()).project(this.camera);
    return Math.hypot((x-r.left)/r.width-(p.x+1)/2, (y-r.top)/r.height-(1-p.y)/2) < 0.065;
  }
  public hitTestKeyAtClientPoint(
'@)
    }
    if ($file -eq 'catEngine.ts') {
        $text = $text.Replace('public boxIdleActions = true;', 'public boxIdleActions = true; public boxLeftMouse = true; private get boxMousePaw() { return this.boxLeftMouse ? this.leftPaw : this.rightPaw; }')
        $text = $text.Replace("this.leftPaw.mode = 'mouse'", "this.boxMousePaw.mode = 'mouse'")
        $text = $text.Replace("this.leftPaw.mode === 'mouse'", "this.boxMousePaw.mode === 'mouse'")
        $text = $text.Replace("this.leftPaw.mode !== 'mouse'", "this.boxMousePaw.mode !== 'mouse'")
        $text = $text.Replace("paw.side === 'left' && (this.mouseLeftDown", "(paw.side === 'left') === this.boxLeftMouse && (this.mouseLeftDown")
        $text = $text.Replace('  public hitTestKeyAtClientPoint(', @'
  public boxHitMouse(x: number, y: number): boolean {
    const p = this.clientToLogical(x,y);
    return !!p && Math.hypot(p.x-this.mouseBaseX-this.mouseOffsetX,p.y-this.mouseBaseY-this.mouseOffsetY) < 26;
  }
  public hitTestKeyAtClientPoint(
'@)
        $text = $text.Replace("window.addEventListener('resize', () => this.resize());", "window.addEventListener('resize', this.boxResize);")
        $text = $text.Replace('  public resize(): void {', "  private readonly boxResize = () => this.resize();`n  public dispose(): void { this.stop(); window.removeEventListener('resize', this.boxResize); }`n  public resize(): void {")
    }
    [IO.File]::WriteAllText($path, $text, [Text.UTF8Encoding]::new($false))
}
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-tkl.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws TKL keyboard adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-runtime.mjs') $target
if ($LASTEXITCODE -ne 0) { throw 'KuroCat runtime adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-keyboard.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws keyboard feedback adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-social.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws social gesture adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-pixelfx.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws PixelFX landing adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-layout.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws desktop layout adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-cursor.mjs')
if ($LASTEXITCODE -ne 0) { throw '7paws global cursor adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-appearance-521.mjs') $target
if ($LASTEXITCODE -ne 0) { throw '7paws appearance adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-plaza.mjs') $target
if ($LASTEXITCODE -ne 0) { throw '7paws Plaza adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-plush-fur.mjs') $target
if ($LASTEXITCODE -ne 0) { throw '7paws plush fur adaptation failed.' }
& node (Join-Path $PSScriptRoot 'adapt-seven-paws-forelegs.mjs') $target
if ($LASTEXITCODE -ne 0) { throw '7paws foreleg adaptation failed.' }
foreach ($file in @('LICENSE', 'NOTICE.md', 'BOX-UPSTREAM.json')) {
    Copy-Item -LiteralPath (Join-Path $repository "modules/SevenPaws/vendor/pixelfx/$file") -Destination (Join-Path $repository "src/DeskBox/Assets/SevenPaws/PixelFX-$file") -Force
}
Copy-Item -LiteralPath (Join-Path $upstream 'LICENSE') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $upstream 'BOX-UPSTREAM.json') -Destination (Join-Path $repository 'src/DeskBox/Assets/SevenPaws/KuroCat-UPSTREAM.json') -Force
