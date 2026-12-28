<#
  多智能体工作台（AgentDesk）· 卸载（@local/dsh-command-deck）

  做四件事：
    1. 从 <DSH_HOME>\profiles\<profile>\package.json 的 dsh.profile.bundles 里去掉本包那一条；
    2. 从同一个文件的 dependencies 里去掉本包那一条；
    3. 删掉 <DSH_HOME>\profiles\<profile>\node_modules\@local\dsh-command-deck 那条链接（指向别处的不动）；
    4. 删掉 <DSH_HOME>\plugins\dsh-command-deck（加 -KeepPluginFiles 就留着）。
  其它插件条目一律不动；账本、会话、工程目录一个不碰。

  清单怎么改：先 ConvertFrom-Json 读成对象、删掉本包那两个键，再按原文件的缩进、换行、编码写回。
  清单写成一行、缩进是 4 空格或 Tab 都能改；写完读回来核一遍，核不过就报错、一个字节都不写。

  删插件目录前先看别的 profile：<DSH_HOME>\profiles\*\package.json 里只要还有一份引用本包，
  目录就留着，只清自己这份，并打印还在用的是哪几个 profile —— 免得把 desktop 的包卸掉。

  装的时候你那份 package.json 备份在同目录 package.json.bak-<时间戳>；本脚本默认不拿备份覆盖
  （免得冲掉你后来改过的东西），只在反做不干净时提示你用哪份备份。

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File .\卸载.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File .\卸载.ps1 -DshHome 'D:\dsh' -Profile web
#>
[CmdletBinding()]
param(
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh-new' }),
  [string]$Profile = 'desktop',
  [switch]$KeepPluginFiles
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

# ── 清单写回：按原缩进 / 原换行 / 原编码输出，键序不变
function Format-JsonScalar($Value) {
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [bool]) { if ($Value) { return 'true' } else { return 'false' } }
  if ($Value -is [string]) { return (ConvertTo-Json -InputObject $Value -Compress) }
  if ($Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [single] -or $Value -is [decimal]) {
    return [Convert]::ToString($Value, [Globalization.CultureInfo]::InvariantCulture)
  }
  return (ConvertTo-Json -InputObject $Value -Compress -Depth 100)
}
function Format-JsonNode($Node, [int]$Level, [string]$Indent, [string]$Nl) {
  if ($null -eq $Node) { return 'null' }
  # 注意：PowerShell 里 `$x -is [pscustomobject]` 对字符串也返回真（一切都包在 PSObject 里），
  # 所以先判标量，再用类型全名判真对象。
  if ($Node -is [string]) { return (ConvertTo-Json -InputObject $Node -Compress) }
  if ($Node -is [bool]) {
    if ($Node) { return 'true' } else { return 'false' }
  }
  if ($Node -is [int] -or $Node -is [long] -or $Node -is [double] -or $Node -is [single] -or $Node -is [decimal]) {
    return [Convert]::ToString($Node, [Globalization.CultureInfo]::InvariantCulture)
  }
  if ($Node -is [System.Collections.IList]) {
    $items = @($Node)
    if ($items.Count -eq 0) { return '[]' }
    $inner = $Indent * ($Level + 1)
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($it in $items) {
      $parts.Add($inner + (Format-JsonNode $it ($Level + 1) $Indent $Nl))
    }
    return '[' + $Nl + (($parts.ToArray()) -join (',' + $Nl)) + $Nl + ($Indent * $Level) + ']'
  }
  if ($Node.GetType().FullName -eq 'System.Management.Automation.PSCustomObject') {
    $props = @($Node.PSObject.Properties)
    if ($props.Count -eq 0) { return '{}' }
    $inner = $Indent * ($Level + 1)
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($p in $props) {
      $parts.Add($inner + (ConvertTo-Json -InputObject $p.Name -Compress) + ': ' + (Format-JsonNode $p.Value ($Level + 1) $Indent $Nl))
    }
    return '{' + $Nl + (($parts.ToArray()) -join (',' + $Nl)) + $Nl + ($Indent * $Level) + '}'
  }
  return (Format-JsonScalar $Node)
}
function Get-ManifestIndent([string]$Text) {
  $m = [regex]::Match($Text, '(?m)^([ \t]+)"')
  if (-not $m.Success) { return '  ' }
  $ws = $m.Groups[1].Value
  if ($ws.StartsWith("`t")) { return "`t" }
  if ($ws.Length -ge 4) { return '    ' }
  return '  '
}
function ConvertTo-ManifestText($Node, [string]$Source) {
  $indent = Get-ManifestIndent $Source
  $nl = if ($Source -match "`r`n") { "`r`n" } else { "`n" }
  $text = Format-JsonNode $Node 0 $indent $nl
  if ($Source.EndsWith("`n")) { $text = $text + $nl }
  return $text
}
function Get-JsonSignature($Node) {
  if ($null -eq $Node) { return 'null' }
  return (ConvertTo-Json -InputObject $Node -Compress -Depth 100)
}

$dsh = [IO.Path]::GetFullPath($DshHome)
$profileDir = Join-Path $dsh "profiles\$Profile"
$manifest = Join-Path $profileDir 'package.json'
$dest = Join-Path $dsh "plugins\$PluginDirName"

Write-Step "卸载位置"
Write-Ok "DSH_HOME $dsh"
Write-Ok "profile  $profileDir"

if (-not (Test-Path $manifest)) { throw "profile 缺 package.json：$manifest" }

$bytes = [IO.File]::ReadAllBytes($manifest)
$hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
$outEncoding = if ($hasBom) { New-Object System.Text.UTF8Encoding($true) } else { $Utf8NoBom }
$raw = [IO.File]::ReadAllText($manifest, [Text.Encoding]::UTF8)
$original = $raw

$obj = $null
try { $obj = $original | ConvertFrom-Json } catch { $obj = $null }
if ($null -eq $obj) {
  throw "profile 的 package.json 不是合法 JSON，什么都没动（链接、插件目录都还在）：$manifest。先修好清单再卸，或用同目录 package.json.bak-<时间戳> 还原。"
}

# ── 0. 装的时候记下的改前状态：有就按它反做，没有就按「删掉本包两条」反做
$stateFile = Join-Path $profileDir '.指挥台-安装.json'
$state = $null
if (Test-Path $stateFile) {
  try { $state = [IO.File]::ReadAllText($stateFile, [Text.Encoding]::UTF8) | ConvertFrom-Json } catch { $state = $null }
}
$depBefore = if ($state -and $null -ne $state.PSObject.Properties['依赖改前']) { [string]$state.'依赖改前' } else { $null }
$bundleBefore = if ($state -and $null -ne $state.PSObject.Properties['bundles改前']) { [bool]$state.'bundles改前' } else { $false }

# ── 1. bundles 里那一条
$removedBundle = $false
if ($bundleBefore) {
  Write-Step "装之前 bundles 里就有本包，保留原样"
} else {
  $bundleNode = $null
  if ($null -ne $obj.dsh -and $null -ne $obj.dsh.profile) { $bundleNode = $obj.dsh.profile.bundles }
  if ($null -eq $bundleNode) {
    Write-Step "清单里本来就没有 dsh.profile.bundles，不用改"
  } else {
    $beforeList = @($bundleNode)
    $afterList = @($beforeList | Where-Object { $_ -ne $PkgName })
    if ($afterList.Count -eq $beforeList.Count) {
      Write-Step "bundles 里本来就没有本包"
    } else {
      $obj.dsh.profile.bundles = [object[]]$afterList
      $removedBundle = $true
      Write-Step "bundles 已去掉本包"
      Write-Ok ("还剩：" + (@($afterList) -join '、'))
    }
  }
}

# ── 2. dependencies 里那一条
$removedDep = $false
$restoredDep = $false
if ($null -eq $obj.dependencies) {
  Write-Step "清单里本来就没有 dependencies，不用改"
} elseif ($depBefore) {
  $obj.dependencies | Add-Member -NotePropertyName $PkgName -NotePropertyValue $depBefore -Force
  $removedDep = $false
  $restoredDep = $true
  Write-Step "dependencies 已改回装之前的值"
  Write-Ok $depBefore
} elseif ($null -ne $obj.dependencies.PSObject.Properties[$PkgName]) {
  $obj.dependencies.PSObject.Properties.Remove($PkgName)
  $removedDep = $true
  Write-Step "dependencies 已去掉本包"
} else {
  Write-Step "dependencies 里本来就没有本包"
}

# ── 3. 写回前先自己核一遍：本包没了、别人一条不少、其它顶层项一字不动
if ($removedBundle -or $removedDep -or $restoredDep) {
  $newText = ConvertTo-ManifestText $obj $original
  $checkObj = $null
  try { $checkObj = $newText | ConvertFrom-Json } catch { $checkObj = $null }
  $bad = $null
  if ($null -eq $checkObj) {
    $bad = '写回去的文本不是合法 JSON'
  } elseif (-not $bundleBefore -and @($checkObj.dsh.profile.bundles) -contains $PkgName) {
    $bad = 'bundles 里还有本包'
  } elseif (-not $depBefore -and $null -ne $checkObj.dependencies -and $null -ne $checkObj.dependencies.PSObject.Properties[$PkgName]) {
    $bad = 'dependencies 里还有本包'
  } else {
    foreach ($prop in @($obj.dependencies.PSObject.Properties)) {
      if ($null -eq $prop) { continue }
      if ($prop.Name -eq $PkgName) { continue }
      if ($null -eq $obj.dependencies.PSObject.Properties[$prop.Name]) { continue }
      $kept = $null
      if ($null -ne $checkObj.dependencies) { $kept = $checkObj.dependencies.PSObject.Properties[$prop.Name] }
      if ($null -eq $kept) { $bad = "dependencies.$($prop.Name) 丢了" }
      elseif ($kept.Value -ne $prop.Value) { $bad = "dependencies.$($prop.Name) 的值变了" }
    }
    if ($null -ne $obj.dsh -and $null -ne $obj.dsh.profile) {
      foreach ($entry in @($obj.dsh.profile.bundles)) {
        if ($null -eq $entry) { continue }
        if ($entry -eq $PkgName) { continue }
        if (@($checkObj.dsh.profile.bundles) -notcontains $entry) { $bad = "bundles 里的 $entry 丢了" }
      }
    }
    foreach ($prop in @($obj.PSObject.Properties)) {
      if ($null -eq $prop) { continue }
      if ($prop.Name -eq 'dependencies' -or $prop.Name -eq 'dsh') { continue }
      $other = $null
      if ($null -ne $checkObj.PSObject.Properties[$prop.Name]) { $other = $checkObj.PSObject.Properties[$prop.Name].Value }
      if ((Get-JsonSignature $prop.Value) -ne (Get-JsonSignature $other)) { $bad = "$($prop.Name) 被改动了" }
    }
    $rootBefore = @($obj.PSObject.Properties.Name)
    $rootAfter = @($checkObj.PSObject.Properties.Name)
    if ($rootBefore.Count -ne $rootAfter.Count) { $bad = '顶层键的数量变了' }
  }
  if ($bad) {
    throw "反做后自检不过（$bad），一个字节都没写（链接、插件目录都还在）：$manifest。请用同目录 package.json.bak-<时间戳> 还原，或手工删掉 $PkgName 那两条。"
  }
  [IO.File]::WriteAllText($manifest, $newText, $outEncoding)
  if ($newText -eq $original) {
    Write-Step "package.json 本来就是干净的，内容没变"
  } else {
    Write-Step "package.json 已写回"
  }
} else {
  Write-Step "清单里本来就没有本包，不用写"
}
if (Test-Path $stateFile) { Remove-Item -LiteralPath $stateFile -Force }

# ── 4. node_modules 链接（只删指向本包的，指向别处的不动）
$scopeDir = Join-Path $profileDir 'node_modules\@local'
$linkPath = Join-Path $scopeDir $PluginDirName
$linkTarget = [IO.Path]::GetFullPath($dest)
if (Test-Path -LiteralPath $linkPath) {
  $item = Get-Item -LiteralPath $linkPath -Force
  $isLink = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
  if ($isLink) {
    $current = Get-LinkTargetPath $linkPath $scopeDir
    if ($current -and $current.TrimEnd('\') -ieq $linkTarget.TrimEnd('\')) {
      Remove-LinkOnly $linkPath
      Write-Step "node_modules 链接已删"
      Write-Ok $linkPath
    } else {
      Write-Step "链接指向别处，不动"
      Write-Ok "$linkPath → $current"
    }
  } else {
    Write-Step "这个位置不是链接（实目录或文件），不动"
    Write-Ok $linkPath
  }
} else {
  Write-Step "node_modules 链接本来就不在"
}

# ── 5. 插件目录：别的 profile 还引用本包就留着
$referencing = @()
$profilesRoot = Join-Path $dsh 'profiles'
if (Test-Path -LiteralPath $profilesRoot) {
  foreach ($pfDir in @(Get-ChildItem -LiteralPath $profilesRoot -Directory -Force -ErrorAction SilentlyContinue)) {
    if ($pfDir.FullName.TrimEnd('\') -ieq $profileDir.TrimEnd('\')) { continue }
    $otherManifest = Join-Path $pfDir.FullName 'package.json'
    if (-not (Test-Path -LiteralPath $otherManifest)) { continue }
    $other = $null
    try { $other = [IO.File]::ReadAllText($otherManifest, [Text.Encoding]::UTF8) | ConvertFrom-Json } catch { $other = $null }
    if ($null -eq $other) { continue }
    $hasDep = ($null -ne $other.dependencies) -and ($null -ne $other.dependencies.PSObject.Properties[$PkgName])
    $hasBundle = $false
    if ($null -ne $other.dsh -and $null -ne $other.dsh.profile) { $hasBundle = @($other.dsh.profile.bundles) -contains $PkgName }
    if ($hasDep -or $hasBundle) { $referencing += $pfDir.Name }
  }
}

$inside = $false
if ($PSScriptRoot) { $inside = ([IO.Path]::GetFullPath($PSScriptRoot)).StartsWith([IO.Path]::GetFullPath($dest), [StringComparison]::OrdinalIgnoreCase) }
if ($KeepPluginFiles) {
  Write-Step "插件文件保留：$dest"
} elseif ($referencing.Count -gt 0) {
  Write-Step "别的 profile 还在用这份包，插件目录留着"
  Write-Ok ("还在用：" + ($referencing -join '、') + "；本 profile 的条目已清，其余 profile 不受影响")
  Write-Ok $dest
} elseif ($inside) {
  Write-Step "本脚本正从插件目录里运行，目录留给你手工删"
  Write-Ok "重启宿主后执行：Remove-Item -LiteralPath '$dest' -Recurse -Force"
} elseif (Test-Path $dest) {
  Remove-Item -LiteralPath $dest -Recurse -Force
  Write-Step "插件文件已删除"
  Write-Ok $dest
} else {
  Write-Step "插件目录本来就不存在"
}

Write-Step "卸完了"
Write-Host ""
Write-Host "重启宿主后生效（六件一起停）。账本、会话、工程目录都没动。"
Write-Host "装的时候的备份在：$profileDir\package.json.bak-* 与 pnpm-lock.yaml.bak-*"
