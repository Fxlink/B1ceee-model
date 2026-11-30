# Grant inbound access to the Xiaobing workbench only from trusted subnets.
# Run in an elevated PowerShell:
#   powershell -ExecutionPolicy Bypass -File 部署\防火墙放行.ps1 -RemoteAddress 192.168.60.0/24,10.8.0.0/24

param(
    [int]$Port = 8765,
    [string[]]$RemoteAddress = @('192.168.60.0/24')
)

$conf = Join-Path $PSScriptRoot '..\server\server.conf'
if (Test-Path $conf) {
    $line = Select-String -Path $conf -Pattern '^\s*WORKBENCH_PORT\s*=' | Select-Object -First 1
    if ($line) {
        $value = ($line.Line -split '=', 2)[1].Trim().Trim('"').Trim("'")
        $parsed = 0
        if ([int]::TryParse($value, [ref]$parsed)) { $Port = $parsed }
    }
}

$ruleName = "Xiaobing Workbench $Port"
Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Out-Null

New-NetFirewallRule `
    -DisplayName $ruleName `
    -Description 'LAN and VPN clients only; never open to the Internet.' `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $Port `
    -RemoteAddress $RemoteAddress `
    -Profile Any `
    -Enabled True | Out-Null

Write-Host "Firewall rule created:"
Get-NetFirewallRule -DisplayName $ruleName |
    Select-Object DisplayName, Enabled, Direction, Action |
    Format-Table -AutoSize

Write-Host "Allowed sources: $($RemoteAddress -join ', ')"
Write-Host "Do NOT create a port-forwarding rule on the router/edge for this port."
