<#
  多智能体工作台（AgentDesk）· 一键安装（@local/dsh-command-deck）

  做六件事（顺序：先改清单，再复制包、建链接，中途失败按记录回滚）：
    1. 备份 profile 的 package.json 与 pnpm-lock.yaml（同目录 .bak-<时间戳>）；
    2. 在 <DSH_HOME>\profiles\<profile>\package.json 的 dependencies 里加一条 link: 依赖（已有就更新路径）；
       在同一个文件的 dsh.profile.bundles 里加一条本包条目（已有就不动，不重复）；写完自检，不过就整份写回原样；
    3. 把本包复制到 <DSH_HOME>\plugins\dsh-command-deck（该目录是链接时先停下，见下）；
    4. 在 <DSH_HOME>\profiles\<profile>\node_modules\@local\ 下建一条指向本包的链接（Junction）；
       这个位置被真目录或有文件占着时，改名成 .dirbak-<时间戳> / .filebak-<时间戳> 留着，不删；
    5. 记下装前状态（.指挥台-安装.json），供卸载原样反做；
    6. 在工程根建 员工资料\（环节产物的落点）与 员工资料\.dsh-root（员工规则指令根
       标记，已存在不覆盖）。传 -ProjectRoot 就用它；不传则只在
       当前目录确实是工程根（有 AGENTS.md 或 账本\账本.json）时建，别的目录不碰。

  两条保护：
    · <DSH_HOME>\plugins\dsh-command-deck 若是链接（Junction/符号链接），脚本停下、打印它指向哪，
      要显式加 -Force 才继续；继续前先把那个目录整个备份成 dsh-command-deck.dirbak-<时间戳>。
    · 任一步失败，按进门前记下的现场回滚（清单写回、本次新建的链接与目录删掉），并打印「留下了什么」。

  其它插件条目一律不动。宿主按 node 解析 bundle，第 4 步那条链接就是「找得到包」的关键。

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1 -DshHome 'D:\dsh' -Profile web
    powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1 -ProjectRoot 'D:\projects\my-app'
    powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1 -Force

  参数：
    -DshHome   DSH 数据目录。缺省取环境变量 DSH_HOME，未设则 %USERPROFILE%\.dsh-new。
    -Profile   profile 名，缺省 desktop。
    -ProjectRoot
            工程根（绝对路径）。给了就在它下面建 员工资料\ 与 .dsh-root；不给则按当前目录判定。
    -Force    插件目录是链接时继续装（先整目录备份）。
    -RunPnpmInstall
            兜底用，一般用不到。脚本会自己建 node_modules 链接；只有链接建不上
            （系统不让建 Junction、或 profile 目录被占用）时，才在 profile 目录跑一次
            pnpm install 让包管理器自己建。只有这一步会联网。
#>
[CmdletBinding()]
param(
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh-new' }),
  [string]$Profile = 'desktop',
  [string]$ProjectRoot = '',
  [switch]$Force,
  [switch]$RunPnpmInstall
)

$ErrorActionPreference = 'Stop'
$PkgName = '@local/dsh-command-deck'
$PluginDirName = 'dsh-command-deck'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Step([string]$Text) { Write-Host "== $Text" }
function Write-Ok([string]$Text) { Write-Host "   $Text" }

function Get-LinkTargetPath([string]$Path, [string]$Parent) {
  $raw = @((Get-Item -LiteralPath $Path -Force).Target) | Where-Object { $_ } | Select-Object -First 1
  if (-not $raw) { return $null }
  $raw = [string]$raw
  if ([IO.Path]::IsPathRooted($raw)) { return [IO.Path]::GetFullPath($raw) }
  return [IO.Path]::GetFullPath((Join-Path $Parent $raw))
}
function Remove-LinkOnly([string]$Path) {
  # 只拆链接、不跟进目标：.NET 的 Delete(...,$false) 与 cmd 的 rmdir 都只动 reparse point。
  try { [IO.Directory]::Delete($Path, $false) } catch { $null = cmd /c rmdir "$Path" 2>&1 }
  if (Test-Path -LiteralPath $Path) { throw "删不掉原链接：$Path（可能正被占用；关掉宿主再试一次）" }
}

# ── 0. 定位
$src = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path (Join-Path $src 'package.json'))) {
  throw "找不到包根：$src（安装.ps1 应位于解压后的 dsh-command-deck\安装\ 里）"
}
$dsh = [IO.Path]::GetFullPath($DshHome)
$profileDir = Join-Path $dsh "profiles\$Profile"
$manifest = Join-Path $profileDir 'package.json'
$lockFile = Join-Path $profileDir 'pnpm-lock.yaml'
$dest = Join-Path $dsh "plugins\$PluginDirName"
$scopeDir = Join-Path $profileDir 'node_modules\@local'
$linkPath = Join-Path $scopeDir $PluginDirName
$linkTarget = [IO.Path]::GetFullPath($dest)

Write-Step "安装位置"
Write-Ok "包根     $src"
Write-Ok "DSH_HOME $dsh"
Write-Ok "profile  $profileDir"
Write-Ok "插件目录 $dest"

if (-not (Test-Path $profileDir)) {
  throw "profile 目录不存在：$profileDir。确认 DSH 装好了、profile 名对了（-Profile），再跑一次。"
}
if (-not (Test-Path $manifest)) {
  throw "profile 缺 package.json：$manifest。先用宿主建一次该 profile。"
}

# ── 1. 把该拦的一次拦完：这一步什么都不改
$bytes = [IO.File]::ReadAllBytes($manifest)
$hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
$outEncoding = if ($hasBom) { New-Object System.Text.UTF8Encoding($true) } else { $Utf8NoBom }
$raw = [IO.File]::ReadAllText($manifest, [Text.Encoding]::UTF8)
$original = $raw
$oldObj = $null
try { $oldObj = $original | ConvertFrom-Json } catch { $oldObj = $null }
if ($null -eq $oldObj) {
  throw "profile 的 package.json 不是合法 JSON，什么都没动：$manifest"
}
if ($null -eq $oldObj.dependencies) {
  throw "profile 的 package.json 里没有 dependencies 对象，加不了依赖，什么都没动。先手工补上 `"dependencies`": {} 再跑：$manifest"
}
if ($null -eq $oldObj.dsh -or $null -eq $oldObj.dsh.profile -or $null -eq $oldObj.dsh.profile.bundles) {
  throw "profile 的 package.json 里没有 dsh.profile.bundles 数组，装上也加载不起来，什么都没动：$manifest"
}

$destExists = Test-Path -LiteralPath $dest
$destIsLink = $false
$destLinkKind = ''
$destTarget = $null
if ($destExists) {
  $destItem = Get-Item -LiteralPath $dest -Force
  $destIsLink = [bool]($destItem.Attributes -band [IO.FileAttributes]::ReparsePoint)
  if ($destIsLink) {
    $destLinkKind = if ($destItem.LinkType) { [string]$destItem.LinkType } else { '链接' }
    $destTarget = Get-LinkTargetPath $dest (Split-Path $dest -Parent)
    if (-not $destTarget) { $destTarget = [string]$destItem.Target }
    Write-Step "插件目录是个链接，先停下"
    Write-Ok "$dest"
    Write-Ok "→ $destTarget"
    if (-not $Force) {
      throw "插件目录是$destLinkKind，指向 $destTarget。继续装会把这套发布包写进那个目录、覆盖同名文件。确认要这样，加 -Force 再跑一次（脚本会先把该目录整个备份成 $dest.dirbak-<时间戳>）。什么都没动。"
    }
    Write-Ok "你加了 -Force：先整目录备份，再往链接指向的目录里写"
  } elseif (-not $destItem.PSIsContainer) {
    throw "插件目录的位置被一个文件占着：$dest。先把它挪走再跑，脚本不动它。什么都没动。"
  }
}

$linkExists = Test-Path -LiteralPath $linkPath
$linkIsLink = $false
$linkKind = ''
$linkTargetNow = $null
if ($linkExists) {
  $linkItem = Get-Item -LiteralPath $linkPath -Force
  $linkIsLink = [bool]($linkItem.Attributes -band [IO.FileAttributes]::ReparsePoint)
  if ($linkIsLink) {
    $linkKind = if ($linkItem.LinkType) { [string]$linkItem.LinkType } else { '链接' }
    $linkTargetNow = Get-LinkTargetPath $linkPath $scopeDir
  } elseif ($linkItem.PSIsContainer) {
    $linkKind = '真目录'
  } else {
    $linkKind = '普通文件'
  }
}

# 工程根（-ProjectRoot）先验一下：给了但不存在就现在停，别等装完了才报错
if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
  $project = [IO.Path]::GetFullPath($ProjectRoot)
  if (-not (Test-Path -LiteralPath $project)) {
    throw "工程根不存在：$project（先建目录，或别传 -ProjectRoot）。什么都没动。"
  }
}

# ── 2. 备份清单与 lock
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backups = @()
foreach ($file in @($manifest, $lockFile)) {
  if (Test-Path $file) {
    $bak = "$file.bak-$stamp"
    Copy-Item -LiteralPath $file -Destination $bak -Force
    $backups += $bak
  }
}
Write-Step "已备份"
foreach ($bak in $backups) { Write-Ok $bak }
if ($backups.Count -eq 0) { Write-Ok '（两份文件都不存在，没可备份的）' }

$manifestWrote = $false
$destBackupDir = $null
$destCreatedNow = $false
$linkCreatedNow = $false
$linkReplaced = $false
$linkAsidePath = $null

try {
  # ── 3. 先改清单：只在本包那两条上动手，写完自检，不过就写回原样
  $depBefore = $oldObj.dependencies.PSObject.Properties[$PkgName]
  $depBefore = if ($depBefore) { [string]$depBefore.Value } else { $null }
  $bundleBefore = @($oldObj.dsh.profile.bundles) -contains $PkgName
  $nl = if ($raw -match "`r`n") { "`r`n" } else { "`n" }
  $depValue = 'link:' + ($dest -replace '\\', '/')
  $depJson = ConvertTo-Json $depValue -Compress   # 生成带引号的字符串字面量

  # 3a. dependencies
  $depKey = [regex]::Escape('"' + $PkgName + '"')
  $existing = [regex]::Match($raw, $depKey + '\s*:\s*"[^"]*"')
  if ($existing.Success) {
    $raw = $raw.Substring(0, $existing.Index) + ('"' + $PkgName + '": ' + $depJson) + $raw.Substring($existing.Index + $existing.Length)
    Write-Step "dependencies 里已有本包，更新路径"
    Write-Ok $depValue
  } else {
    $deps = [regex]::Match($raw, '"dependencies"\s*:\s*\{')
    if (-not $deps.Success) { throw "profile 的 package.json 里没有 dependencies 对象，请手工加一条 `"$PkgName`": `"$depValue`"" }
    $open = $deps.Index + $deps.Length - 1
    $head = $raw.Substring(0, $open + 1)
    $tail = $raw.Substring($open + 1)
    $ws = [regex]::Match($tail, '^\s*').Value
    $after = $tail.Substring($ws.Length)
    if ($after.StartsWith('}')) {
      # 空对象：不加逗号，保持缩进对齐
      $closeIndent = if ($ws.Contains($nl)) { ($ws -split [regex]::Escape($nl))[-1] } else { '' }
      $indent = $closeIndent + '  '
      $raw = $head + $nl + $indent + ('"' + $PkgName + '": ' + $depJson) + $nl + $closeIndent + $after
    } else {
      $indent = [regex]::Match($after, '(?m)^([ \t]*)"').Groups[1].Value
      if ($indent -eq '') { $indent = '    ' }
      $raw = $head + $nl + $indent + ('"' + $PkgName + '": ' + $depJson + ',') + $tail
    }
    Write-Step "dependencies 新增一条"
    Write-Ok $depValue
  }

  # 3b. dsh.profile.bundles
  $bundles = [regex]::Match($raw, '"bundles"\s*:\s*\[')
  if (-not $bundles.Success) { throw "profile 的 package.json 里没有 dsh.profile.bundles 数组" }
  $bOpen = $bundles.Index + $bundles.Length - 1
  $bRest = $raw.Substring($bOpen + 1)
  $bEnd = $bRest.IndexOf(']')
  if ($bEnd -lt 0) { throw "dsh.profile.bundles 数组没有闭合的 ]" }
  $bBody = $bRest.Substring(0, $bEnd)
  if ($bBody -match [regex]::Escape('"' + $PkgName + '"')) {
    Write-Step "bundles 里已有本包，不重复添加"
  } else {
    $bTail = $bRest.Substring($bEnd)
    $bPrefix = $bBody
    if ($bPrefix.Trim() -eq '') {
      # 空数组：不加逗号
      $indent = '        '
      $raw = $raw.Substring(0, $bOpen + 1) + $nl + $indent + ('"' + $PkgName + '"') + $nl + $indent.Substring(0, [Math]::Max($indent.Length - 2, 0)) + $bTail
    } else {
      $indent = [regex]::Match($bPrefix, '(?m)^([ \t]*)"').Groups[1].Value
      if ($indent -eq '') { $indent = '        ' }
      $raw = $raw.Substring(0, $bOpen + 1) + $nl + $indent + ('"' + $PkgName + '",') + $bRest
    }
    Write-Step "bundles 新增一条"
  }
  Write-Ok $PkgName

  # 3c. 写完自检；不合格就写回原样（还没复制、没建链接，回滚只这一处）
  $newObj = $null
  try { $newObj = $raw | ConvertFrom-Json } catch { $newObj = $null }
  $bad = $null
  if ($null -eq $newObj) {
    $bad = '改完后不是合法 JSON'
  } elseif ($newObj.dependencies.PSObject.Properties[$PkgName].Value -ne $depValue) {
    $bad = "dependencies 里读回来的不是 $depValue"
  } elseif (@($newObj.dsh.profile.bundles | Where-Object { $_ -eq $PkgName }).Count -ne 1) {
    $bad = 'bundles 里本包条目不是正好一条'
  } else {
    foreach ($prop in @($oldObj.dependencies.PSObject.Properties)) {
      if ($null -eq $prop) { continue }
      $key = $prop.Name
      if ($key -ne $PkgName -and $newObj.dependencies.PSObject.Properties[$key].Value -ne $prop.Value) { $bad = "dependencies.$key 被改动了" }
    }
    foreach ($entry in @($oldObj.dsh.profile.bundles)) {
      if ($null -eq $entry) { continue }
      if ($entry -ne $PkgName -and @($newObj.dsh.profile.bundles) -notcontains $entry) { $bad = "bundles 里的 $entry 丢了" }
    }
    foreach ($section in @('name', 'private')) {
      if ("$($oldObj.$section)" -ne "$($newObj.$section)") { $bad = "$section 被改动了" }
    }
  }
  if ($bad) {
    [IO.File]::WriteAllText($manifest, $original, $outEncoding)
    throw "自检不过（$bad），已把 package.json 写回原样。请把上面的备份路径和这条错误一起报出来。"
  }
  [IO.File]::WriteAllText($manifest, $raw, $outEncoding)
  $manifestWrote = $true
  Write-Step "清单已改好并自检通过"
  Write-Ok "dependencies.$PkgName = $depValue"
  Write-Ok "bundles 含 $PkgName 一条；其它条目一字未动"

  # ── 4. 插件目录是链接且加了 -Force：先整目录备份，再写
  if ($destIsLink) {
    $destBackupDir = "$dest.dirbak-$stamp"
    Write-Step "插件目录是$destLinkKind，先整目录备份"
    Write-Ok "$dest → $destBackupDir"
    $null = robocopy $dest $destBackupDir /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS
    if ($LASTEXITCODE -ge 8) { throw "备份 $dest 失败：robocopy 返回 $LASTEXITCODE" }
    Write-Ok "备份完成（robocopy rc=$LASTEXITCODE）"
  }

  # ── 5. 复制包
  if ([IO.Path]::GetFullPath($src) -eq [IO.Path]::GetFullPath($dest)) {
    Write-Step "包已就位，跳过复制"
    Write-Ok $dest
  } else {
    Write-Step "复制包 → $dest"
    $null = New-Item -ItemType Directory -Path (Split-Path $dest -Parent) -Force
    if (-not $destExists) { $destCreatedNow = $true }
    $null = robocopy $src $dest /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS
    if ($LASTEXITCODE -ge 8) { throw "复制失败：robocopy 返回 $LASTEXITCODE" }
    Write-Ok "复制完成（robocopy rc=$LASTEXITCODE）"
  }

  # ── 6. 建 node_modules 链接（宿主按 node 解析 bundle，光写 link: 依赖不够）
  Write-Step "建链接"
  Write-Ok "$linkPath → $dest"
  $null = New-Item -ItemType Directory -Path $scopeDir -Force
  if (-not $linkExists) {
    $null = New-Item -ItemType Junction -Path $linkPath -Target $dest
    $linkCreatedNow = $true
    Write-Ok '已建链接（Junction）'
  } elseif ($linkIsLink) {
    if ($linkTargetNow -and $linkTargetNow.TrimEnd('\') -ieq $linkTarget.TrimEnd('\')) {
      Write-Ok '链接已正确，不用重建'
    } else {
      Write-Ok "原链接指向 $linkTargetNow，改指本包"
      Remove-LinkOnly $linkPath
      $null = New-Item -ItemType Junction -Path $linkPath -Target $dest
      $linkCreatedNow = $true
      $linkReplaced = $true
      Write-Ok '已重建链接（Junction）'
    }
  } else {
    # 这个位置被真目录或普通文件占着：改名留着，两种占位同一套规则
    $suffix = if ($linkKind -eq '真目录') { 'dirbak' } else { 'filebak' }
    $linkAsidePath = "$linkPath.$suffix-$stamp"
    Move-Item -LiteralPath $linkPath -Destination $linkAsidePath
    Write-Ok "原位置是$linkKind（不是链接），已改名留着：$linkAsidePath"
    $null = New-Item -ItemType Junction -Path $linkPath -Target $dest
    $linkCreatedNow = $true
    Write-Ok '已建链接（Junction）'
  }
  $probe = Join-Path $linkPath 'package.json'
  if (-not (Test-Path -LiteralPath $probe)) {
    throw "链接建好了但读不到包：$probe。确认 $dest\package.json 在；或加 -RunPnpmInstall 走兜底。"
  }
  Write-Ok "验证通过：$probe"

  # ── 7. 记下改前状态，供卸载原样反做（已存在就不覆盖：留着第一次装之前那一份）
  $stateFile = Join-Path $profileDir '.指挥台-安装.json'
  if (Test-Path $stateFile) {
    Write-Ok "沿用上次记下的安装状态 $stateFile"
  } else {
    $state = [ordered]@{
      '包' = $PkgName
      '安装时间' = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss')
      '插件目录' = $dest
      '依赖改前' = $depBefore
      'bundles改前' = $bundleBefore
      '备份' = @($backups)
    }
    [IO.File]::WriteAllText($stateFile, (ConvertTo-Json $state -Depth 4), $Utf8NoBom)
    Write-Ok "安装状态 $stateFile"
  }
} catch {
  $failure = $_
  # 按进门前记下的现场回滚：清单写回、本次新建的链接与目录删掉
  if ($manifestWrote) {
    try { [IO.File]::WriteAllText($manifest, $original, $outEncoding); $manifestWrote = $false; $manifestRolledBack = $true } catch { $manifestRolledBack = $false }
  } else {
    $manifestRolledBack = $true
  }
  if ($linkCreatedNow -and (Test-Path -LiteralPath $linkPath)) {
    try { Remove-LinkOnly $linkPath } catch { }
  }
  if ($destCreatedNow -and (Test-Path -LiteralPath $dest)) {
    try { Remove-Item -LiteralPath $dest -Recurse -Force } catch { }
  }
  Write-Host ""
  Write-Host "== 装到一半失败：留下了什么"
  if ($manifestRolledBack) {
    Write-Host "   清单      profile 的 package.json 回到装前原样"
  } else {
    Write-Host "   清单      写回失败！请用备份还原：$($backups -join ' 、')"
  }
  if (Test-Path -LiteralPath $dest) {
    if ($destCreatedNow) { Write-Host "   插件目录  本次新建的删不掉，还在：$dest" }
    elseif ($destIsLink) { Write-Host "   插件目录  还是那条链接，链接指向的目录里已有新包的文件：$dest → $destTarget" }
    else { Write-Host "   插件目录  装之前就在，内容可能已被新包覆盖一半：$dest" }
  } else {
    Write-Host "   插件目录  没有留下（回到装前状态）"
  }
  if (Test-Path -LiteralPath $linkPath) {
    Write-Host "   链接      还在：$linkPath（指向 $((Get-LinkTargetPath $linkPath $scopeDir))）"
  } else {
    Write-Host "   链接      没有留下（回到装前状态）"
  }
  if ($linkAsidePath) { Write-Host "   改名前的位置  留着一份：$linkAsidePath" }
  if ($destBackupDir -and (Test-Path -LiteralPath $destBackupDir)) { Write-Host "   插件目录备份  在：$destBackupDir" }
  if ($backups.Count -gt 0) { Write-Host "   清单备份  在：$($backups -join ' 、')" }
  Write-Host ""
  throw "安装失败：$($failure.Exception.Message)"
}

# ── 7.5 工程落点：在工程根建 员工资料\（环节产物只放这里，工程根不堆目录）与指令根标记
$project = $ProjectRoot
if ([string]::IsNullOrWhiteSpace($project)) {
  # 没传就按当前目录判定：有 AGENTS.md 或 账本\账本.json 才算工程根，别的目录一个都不建。
  $cwdProbe = (Get-Location).Path
  if ((Test-Path -LiteralPath (Join-Path $cwdProbe 'AGENTS.md')) -or (Test-Path -LiteralPath (Join-Path $cwdProbe '账本\账本.json'))) {
    $project = $cwdProbe
  }
}
Write-Step "工程落点"
$employeeDir = $null
if (-not [string]::IsNullOrWhiteSpace($project)) {
  $project = [IO.Path]::GetFullPath($project)
  if (-not (Test-Path -LiteralPath $project)) { throw "工程根不存在：$project（先建目录，或别传 -ProjectRoot）" }
  $employeeDir = Join-Path $project '员工资料'
  $null = New-Item -ItemType Directory -Path $employeeDir -Force
  Write-Ok "员工资料 $employeeDir"
  $employeeMarker = Join-Path $employeeDir '.dsh-root'
  if (-not (Test-Path -LiteralPath $employeeMarker)) {
    $markerText = "员工规则指令根标记：本目录的 AGENTS.md 是员工与只读探查规则；宿主按此标记把 cwd 在本目录下的会话指令根固定在本目录。`n"
    [IO.File]::WriteAllText($employeeMarker, $markerText, $Utf8NoBom)
    Write-Ok ".dsh-root $employeeMarker"
  } else {
    Write-Ok ".dsh-root 已有（$employeeMarker）"
  }
} else {
  Write-Ok '当前目录不是工程根（无 AGENTS.md、无 账本\账本.json），也没传 -ProjectRoot：跳过建 员工资料\'
}

# ── 8. 兜底：链接之外再让包管理器装一遍（默认不做）
if ($RunPnpmInstall) {
  Write-Step "兜底刷新依赖（在 $profileDir 跑 pnpm install）"
  Push-Location $profileDir
  try { $null = & pnpm install } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { Write-Warning "刷新依赖失败（rc=$LASTEXITCODE）。到 profile 目录手工跑 pnpm install 再重启宿主。" }
  else { Write-Ok '完成' }
}

# ── 9. 收尾
$uninstall = 'powershell -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $dest '安装\卸载.ps1') + '" -DshHome "' + $dsh + '" -Profile "' + $Profile + '"'
Write-Step "装好了"
Write-Host ""
Write-Host "链接已就位：$probe"
Write-Host "重启宿主后生效。"
Write-Host "卸载：$uninstall"
if (-not $RunPnpmInstall) {
  Write-Host "万一重启后插件管理里看不到本包：先看 $probe 在不在；不在才在 profile 目录跑一次 pnpm install（兜底，一般用不到）。"
}
