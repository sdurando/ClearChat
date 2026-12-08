[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-p]{32}$')]
    [string] $ExtensionId,
    [ValidateSet('Chrome', 'Edge')]
    [string] $Browser = 'Chrome'
)

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework C# compiler is required.' }

$installPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'ClearChat\AgentBridge'
New-Item -ItemType Directory -Path $installPath -Force | Out-Null
$launcher = Join-Path $installPath 'ClearChatAgentHost.exe'
$launcherSource = Join-Path $PSScriptRoot 'ClearChatAgentSetup.cs'
& $compiler /nologo /target:winexe /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll "/out:$launcher" $launcherSource
if ($LASTEXITCODE -ne 0) { throw 'Could not build the ClearChat native launcher.' }
[System.IO.File]::WriteAllText((Join-Path $installPath 'node-path.txt'), $node, (New-Object System.Text.UTF8Encoding $false))
foreach ($component in @('host', 'discovery', 'adapters')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "specleaf-agent-$component.mjs") -Destination $installPath -Force
}

$name = 'com.specleaf.agent'
$manifestPath = Join-Path $installPath ("$Browser-host.json")
$manifest = @{
    name = $name
    description = 'ClearChat local Markdown agent bridge'
    path = $launcher
    type = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
$json = ConvertTo-Json -InputObject $manifest
[System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding $false))
$productKey = if ($Browser -eq 'Edge') { 'Microsoft\Edge' } else { 'Google\Chrome' }
$registration = "HKCU:\Software\$productKey\NativeMessagingHosts\$name"
New-Item -Path $registration -Force | Out-Null
Set-Item -LiteralPath $registration -Value $manifestPath
Write-Output "ClearChat Agent Bridge installed for $Browser ($ExtensionId)."
