param([switch]$UseDebug,[switch]$Chest)
$CheckBackground=$true
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;using System.Runtime.InteropServices;using System.Text;
public static class PickupNative {
 public delegate bool EnumProc(IntPtr hwnd,IntPtr param);
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc callback,IntPtr param);
 [DllImport("user32.dll")]public static extern bool EnumChildWindows(IntPtr parent,EnumProc callback,IntPtr param);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetClassName(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll")]public static extern IntPtr GetParent(IntPtr hwnd);
 [DllImport("user32.dll")]public static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
 [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")]public static extern IntPtr Style(IntPtr hwnd,int index);
 [DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
 [DllImport("user32.dll")]public static extern IntPtr WindowFromPoint(Point point);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")]public static extern bool GetCursorPos(out Point p);
 [DllImport("user32.dll")]public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 [DllImport("user32.dll")]public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
 [DllImport("user32.dll")]public static extern uint GetDpiForWindow(IntPtr hwnd);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")]public static extern bool IsChild(IntPtr parent,IntPtr child);
 [DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [StructLayout(LayoutKind.Sequential)]public struct Rect {public int Left,Top,Right,Bottom;}
 [StructLayout(LayoutKind.Sequential)]public struct Point {public int X,Y;public Point(int x,int y){X=x;Y=y;}}
}
'@
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$fixture=Join-Path (Join-Path $repo '.ui-tmp') ('desktop-pickups-native-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$kinds=@('power-star','coin-spin','gem-spin','crystal-shard')
$items=0..3 | ForEach-Object { @{id=($_+1).ToString('x32');kind=$kinds[$_];slot=@(2,4,7,9)[$_];spawned_at=$now;expires_at=$now+10800;coins=@(5,10,15,20)[$_]} }
$snapshot=@{connected=$true;message='native fixture';server_time=$now;me=@{user_id='native-pickup-smoke';name='测试';outfit=@{coat='tuxedo';cats=@()};care=@{level=7;hunger=80;mood=80}};desktop_pickups=@{unlocked=$true;next_spawn_at=$now+1200;items=@($items)};sessions=@();events=@();visit_roster=@()}
if($Chest){
 $items=@(@{id='00000000000000000000000000000004';kind='chest-open';slot=9;spawned_at=$now;expires_at=$now+10800;coins_min=10;coins_max=30})
 $snapshot.me.care.level=1;$snapshot.desktop_pickups.unlocked=$false;$snapshot.desktop_pickups.items=$items
}
[IO.File]::WriteAllText((Join-Path $fixture social.json),($snapshot|ConvertTo-Json -Depth 12))
[IO.File]::WriteAllText((Join-Path $fixture settings.json),'{}')
$previous=$env:DESKBOX_SEVENPAWS_HOME
$before=[PickupNative]::GetForegroundWindow()
$cursor=[PickupNative+Point]::new(0,0);[void][PickupNative]::GetCursorPos([ref]$cursor)
$cover=$null;$runtime=$null;$checks=[Collections.Generic.List[string]]::new()
$shell=New-Object -ComObject Shell.Application
function Verify([bool]$ok,[string]$message){if(!$ok){throw $message};$checks.Add($message);Write-Output "PASS $message"}
function VerifyDesktopContextMenu([int]$pointerX,[int]$pointerY,[string]$label){
 [PickupNative]::keybd_event(0x1B,0,0,[UIntPtr]::Zero);[PickupNative]::keybd_event(0x1B,0,2,[UIntPtr]::Zero)
 [void][PickupNative]::SetCursorPos($pointerX,$pointerY);Start-Sleep -Milliseconds 150
 [PickupNative]::mouse_event(8,0,0,0,[UIntPtr]::Zero);[PickupNative]::mouse_event(16,0,0,0,[UIntPtr]::Zero)
 $script:menuOwner=0
 for($attempt=0;$attempt -lt 20 -and !$script:menuOwner;$attempt++){
  Start-Sleep -Milliseconds 100
  [void][PickupNative]::EnumWindows({param($handle,$unused)
   $menuClass=[Text.StringBuilder]::new(128);[void][PickupNative]::GetClassName($handle,$menuClass,128)
   if([PickupNative]::IsWindowVisible($handle) -and $menuClass.ToString() -eq '#32768'){
    [uint32]$ownerPid=0;[void][PickupNative]::GetWindowThreadProcessId($handle,[ref]$ownerPid);$script:menuOwner=$ownerPid;return $false
   };return $true
  },[IntPtr]::Zero)
 }
 [PickupNative]::keybd_event(0x1B,0,0,[UIntPtr]::Zero);[PickupNative]::keybd_event(0x1B,0,2,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 150
 [uint32]$desktopPid=0;[void][PickupNative]::GetWindowThreadProcessId($parent,[ref]$desktopPid)
 Verify ($script:menuOwner -eq $desktopPid) ($label+' opens the Explorer context menu instead of a browser menu')
 Verify (@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) ($label+' never collects treasure')
}
try {
 $shell.MinimizeAll();Start-Sleep -Milliseconds 700
 $env:DESKBOX_SEVENPAWS_HOME=$fixture
 $runtimePath=if($UseDebug){'modules/SevenPaws/src-tauri/target/debug/7paws.exe'}else{'src/DeskBox/Assets/SevenPaws/native/喵咪.exe'}
 $runtime=Start-Process -FilePath (Join-Path $repo $runtimePath) -WorkingDirectory $fixture -WindowStyle Hidden -PassThru
 $script:pickupHandle=[IntPtr]::Zero
 for($i=0;$i -lt 50 -and $script:pickupHandle -eq [IntPtr]::Zero;$i++){
  Start-Sleep -Milliseconds 200
  [void][PickupNative]::EnumWindows({param($hwnd,$param)
   [void][PickupNative]::EnumChildWindows($hwnd,{param($child,$unused)
    $title=[Text.StringBuilder]::new(128);[void][PickupNative]::GetWindowText($child,$title,128)
    [uint32]$ownerPid=0;[void][PickupNative]::GetWindowThreadProcessId($child,[ref]$ownerPid)
    if($title.ToString() -eq '桌面寻宝' -and $ownerPid -eq $runtime.Id){$script:pickupHandle=$child;return $false};return $true
   },[IntPtr]::Zero);return $true
  },[IntPtr]::Zero)
 }
 Verify ($script:pickupHandle -ne [IntPtr]::Zero) 'Native pickup window created'
 Start-Sleep -Milliseconds 1500
 $hwnd=$script:pickupHandle;$parent=[PickupNative]::GetParent($hwnd)
 $overlayClass=[Text.StringBuilder]::new(128);[void][PickupNative]::GetClassName($hwnd,$overlayClass,128)
 Verify ($overlayClass.ToString() -eq 'DeskBoxSevenPawsPickupOverlay') 'Visible surface is a native window, without a WebView child'
 $class=[Text.StringBuilder]::new(128);[void][PickupNative]::GetClassName($parent,$class,128)
 Verify ($class.ToString() -eq 'SHELLDLL_DefView') 'Window is a child of the Explorer desktop view'
 $extended=[PickupNative]::Style($hwnd,-20).ToInt64();$style=[PickupNative]::Style($hwnd,-16).ToInt64()
 Verify (($extended -band 0x80000) -ne 0) 'Treasure is rendered by a native per-pixel alpha layered window'
 Verify (($style -band 0x40000000) -ne 0 -and ($extended -band 8) -eq 0) 'Desktop child never uses topmost'
 Verify (($extended -band 0x8000000) -ne 0 -and ($extended -band 0x40000) -eq 0) 'Window cannot activate and has no taskbar button'
 $rect=[PickupNative+Rect]::new();[void][PickupNative]::GetWindowRect($hwnd,[ref]$rect)
 $work=[Windows.Forms.Screen]::PrimaryScreen.WorkingArea
 Verify ($rect.Bottom -le $work.Bottom -and $rect.Top -ge $work.Top) 'Pickup strip stays above taskbar within desktop work area'
 Verify ([PickupNative]::IsWindowVisible($hwnd)) 'Native desktop strip is visible'
 $dpi=[PickupNative]::GetDpiForWindow($hwnd)/96.0
 $positionCode='import {pickupPosition} from "./modules/SevenPaws/src/pickupModel.ts";console.log(JSON.stringify(pickupPosition(9,Number(process.argv[2]),Number(process.argv[3]),"00000000000000000000000000000004")));'
 Push-Location $repo
 try {
  $pose=($positionCode | & node --experimental-strip-types --input-type=module - (($rect.Right-$rect.Left)/$dpi) (($rect.Bottom-$rect.Top)/$dpi)) | ConvertFrom-Json
  if($LASTEXITCODE -ne 0 -or !$pose){throw 'Pickup fixture position calculation failed'}
 } finally {Pop-Location}
 $x=[int]($rect.Left+$pose.x*$dpi);$y=[int]($rect.Top+($pose.floor-$(if($Chest){10}else{25})*$pose.scale)*$dpi)
 [void][PickupNative]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 600
 Verify (([PickupNative]::Style($hwnd,-20).ToInt64() -band 0x20) -ne 0) 'Rendered treasure remains transparent to mouse input'
 $point=[PickupNative+Point]::new($x,$y)
 $target=[PickupNative]::WindowFromPoint($point)
 Verify ($target -ne $hwnd -and ![PickupNative]::IsChild($hwnd,$target)) 'The overlay never receives treasure pointer input'
 $bmp=[Drawing.Bitmap]::new($rect.Right-$rect.Left,$rect.Bottom-$rect.Top);$graphics=[Drawing.Graphics]::FromImage($bmp)
 $graphics.CopyFromScreen($rect.Left,$rect.Top,0,0,$bmp.Size);$bmp.Save((Join-Path $repo 'output/playwright/desktop-pickups-native.png'));$graphics.Dispose();$bmp.Dispose()
 [void][PickupNative]::SetCursorPos($rect.Left+2,$rect.Top+2);Start-Sleep -Milliseconds 250
 [PickupNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[PickupNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 250
 Verify (@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) 'Left-clicking transparent space leaves treasure uncollected'
 if($CheckBackground){
  $sampleX=$rect.Left+[int](($rect.Right-$rect.Left)*.9);$sampleY=$rect.Bottom-18
  function SamplePixel { $bmp=[Drawing.Bitmap]::new(1,1);$g=[Drawing.Graphics]::FromImage($bmp);$g.CopyFromScreen($sampleX,$sampleY,0,0,$bmp.Size);$color=$bmp.GetPixel(0,0);$g.Dispose();$bmp.Dispose();return $color }
  [void][PickupNative]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 500;$hover=SamplePixel
  [void][PickupNative]::SetCursorPos($rect.Left+2,$rect.Top+2);Start-Sleep -Milliseconds 500;$away=SamplePixel
  Write-Output ('Background hover='+$hover.ToArgb()+' away='+$away.ToArgb())
  for($cycle=0;$cycle -lt 8;$cycle++){
   [void][PickupNative]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 100
   [void][PickupNative]::SetCursorPos($rect.Left+2,$rect.Top+2);Start-Sleep -Milliseconds 100;$again=SamplePixel
   Verify ([Math]::Abs($hover.R-$again.R)+[Math]::Abs($hover.G-$again.G)+[Math]::Abs($hover.B-$again.B) -lt 12) ('Background remains transparent after hover cycle '+$cycle)
  }
  Verify ([Math]::Abs($hover.R-$away.R)+[Math]::Abs($hover.G-$away.G)+[Math]::Abs($hover.B-$away.B) -lt 12) 'Desktop background stays unchanged when leaving a pickup'
  $bmp=[Drawing.Bitmap]::new($rect.Right-$rect.Left,$rect.Bottom-$rect.Top);$g=[Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($rect.Left,$rect.Top,0,0,$bmp.Size);$bmp.Save((Join-Path $repo 'output/playwright/desktop-pickups-pointer-away.png'));$g.Dispose();$bmp.Dispose()
 }
 Verify (([PickupNative]::Style($hwnd,-20).ToInt64() -band 0x20) -ne 0) 'Empty desktop area is click-through'
 $emptyPoint=[PickupNative+Point]::new($rect.Left+2,$rect.Top+2)
 Verify ([PickupNative]::GetAncestor([PickupNative]::WindowFromPoint($emptyPoint),1) -ne $hwnd) 'Empty desktop point resolves outside pickup surface'
 VerifyDesktopContextMenu ($rect.Left+2) ($rect.Top+2) 'Right-clicking transparent space'
 VerifyDesktopContextMenu $x $y 'Right-clicking a treasure'
 $cover=[Windows.Forms.Form]::new();$cover.Text='Desktop pickup coverage test';$cover.StartPosition='Manual';$cover.Bounds=[Drawing.Rectangle]::new($x-80,$rect.Top,160,$rect.Bottom-$rect.Top);$cover.ShowInTaskbar=$false;$cover.TopMost=$false;$cover.Show()
 [Windows.Forms.Application]::DoEvents()
 [void][PickupNative]::SetWindowPos($cover.Handle,[IntPtr]::Zero,$x-80,$y-60,160,120,0x50)
 [Windows.Forms.Application]::DoEvents();[void][PickupNative]::SetCursorPos($x,$y);Start-Sleep -Milliseconds 300
 $point=[PickupNative+Point]::new($x,$y)
 Verify ([PickupNative]::GetAncestor([PickupNative]::WindowFromPoint($point),2) -eq $cover.Handle) 'An ordinary application window covers the pickup'
 Verify (([PickupNative]::Style($hwnd,-20).ToInt64() -band 0x20) -ne 0) 'Covered pickup never captures application mouse input'
 [PickupNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[PickupNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 250
 Verify (@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) 'Clicking a covering application never collects hidden treasure'
 $cover.Hide();[Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 400
 [void][PickupNative]::SetCursorPos($rect.Left+2,$rect.Top+2)
 [PickupNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[void][PickupNative]::SetCursorPos($x,$y);[PickupNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 250
 Verify (@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) 'Desktop selection ending on treasure does not collect it'
 [PickupNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[void][PickupNative]::SetCursorPos($rect.Left+2,$rect.Top+2);[PickupNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 250
 Verify (@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue).Count -eq 0) 'Dragging away from treasure cancels collection'
 [void][PickupNative]::SetCursorPos($x,$y)
 $snapshot.connected=$false
 [IO.File]::WriteAllText((Join-Path $fixture social.json),($snapshot|ConvertTo-Json -Depth 12))
 Start-Sleep -Milliseconds 1400
 Verify (![PickupNative]::IsWindowVisible($hwnd)) 'Disconnect hides the desktop layer'
 $snapshot.connected=$true
 [IO.File]::WriteAllText((Join-Path $fixture social.json),($snapshot|ConvertTo-Json -Depth 12))
 Start-Sleep -Milliseconds 1600
 Verify ([PickupNative]::IsWindowVisible($hwnd)) 'Reconnect automatically restores the desktop layer'
 Verify (([PickupNative]::Style($hwnd,-20).ToInt64() -band 0x20) -ne 0) 'Reconnected overlay remains mouse-transparent'
 Start-Sleep -Milliseconds 350
 $foreground=[PickupNative]::GetForegroundWindow()
 [PickupNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);[PickupNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 350
 if($Chest){
  Start-Sleep -Milliseconds 500
  $opening=[Drawing.Bitmap]::new($rect.Right-$rect.Left,$rect.Bottom-$rect.Top);$openGraphics=[Drawing.Graphics]::FromImage($opening)
  $openGraphics.CopyFromScreen($rect.Left,$rect.Top,0,0,$opening.Size);$openGraphics.Dispose()
  $opening.Save((Join-Path $repo 'output/playwright/desktop-pickups-chest-opening-native.png'))
  $closed=[Drawing.Bitmap]::FromFile((Join-Path $repo 'output/playwright/desktop-pickups-native.png'))
  $changed=0
  for($pixelY=[Math]::Max(0,$y-$rect.Top-65);$pixelY -lt [Math]::Min($opening.Height,$y-$rect.Top+55);$pixelY+=2){
   for($pixelX=[Math]::Max(0,$x-$rect.Left-80);$pixelX -lt [Math]::Min($opening.Width,$x-$rect.Left+80);$pixelX+=2){
    if($closed.GetPixel($pixelX,$pixelY).ToArgb() -ne $opening.GetPixel($pixelX,$pixelY).ToArgb()){$changed++}
   }
  }
  $closed.Dispose();$opening.Dispose()
  Verify ($changed -gt 100) ('Native layered chest animation changes pixels after collection ('+$changed+' sampled differences)')
 }
 $commands=@(Get-ChildItem -LiteralPath (Join-Path $fixture social-commands) -Filter '*.json' -ErrorAction SilentlyContinue)
 Verify ($commands.Count -eq 1) 'Direct left click without Alt queues exactly one collection command'
 $command=Get-Content -LiteralPath $commands[0].FullName -Raw | ConvertFrom-Json
 Verify ($command.action -eq 'collect_pickup' -and $command.pickup -eq $items[-1].id) 'Real desktop click targets the visible pickup'
 Write-Output ('Foreground before='+$foreground+' after='+[PickupNative]::GetForegroundWindow())
 Verify ([PickupNative]::GetForegroundWindow() -eq $foreground) 'Collecting keeps the previous foreground window'
 $report=@{checks=@($checks);parent_class=$class.ToString();rectangle=@{left=$rect.Left;top=$rect.Top;right=$rect.Right;bottom=$rect.Bottom};dpi=$dpi;runtime_pid=$runtime.Id;fixture=$fixture;background_hover=$hover.ToArgb();background_away=$away.ToArgb()}
 [IO.File]::WriteAllText((Join-Path $repo '.ui-tmp/desktop-pickups-native-report.json'),($report|ConvertTo-Json -Depth 8))
} finally {
 [PickupNative]::keybd_event(0x1B,0,0,[UIntPtr]::Zero);[PickupNative]::keybd_event(0x1B,0,2,[UIntPtr]::Zero)
 if($cover){$cover.Close();$cover.Dispose()}
 [void][PickupNative]::SetCursorPos($cursor.X,$cursor.Y)
 if($runtime -and !$runtime.HasExited){Stop-Process -Id $runtime.Id -Force}
 $env:DESKBOX_SEVENPAWS_HOME=$previous
 $shell.UndoMinimizeAll()
}

