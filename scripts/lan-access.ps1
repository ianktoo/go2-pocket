# Windows: let phones on your local network reach the dev server (and optionally the simulator).
# Only needed if you do NOT use `npm run phone` (adb reverse needs no firewall changes).
#
#   Run in an ADMINISTRATOR PowerShell from the go2-pocket folder:
#     .\scripts\lan-access.ps1 enable            # allow the app port 5186 from the local subnet only
#     .\scripts\lan-access.ps1 enable -Sim       # also allow the simulator port 8399
#     .\scripts\lan-access.ps1 status
#     .\scripts\lan-access.ps1 disable           # remove the rules again
#
# It adds named inbound rules scoped to the LOCAL SUBNET on the Private/Domain profiles. It never turns the
# Windows firewall off. If your Wi-Fi is classed "Public", set it to Private first (Settings > Network).
param(
  [Parameter(Position = 0)][ValidateSet('enable', 'disable', 'status')][string]$Action = 'status',
  [int]$AppPort = 5186, [int]$SimPort = 8399, [switch]$Sim
)
$group = 'Go2 Pocket dev'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($Action -ne 'status' -and -not $isAdmin) { Write-Error 'Run this in an Administrator PowerShell.'; exit 1 }

switch ($Action) {
  'enable' {
    Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    $ports = @($AppPort); if ($Sim) { $ports += $SimPort }
    foreach ($p in $ports) {
      New-NetFirewallRule -DisplayName "$group (TCP $p)" -Group $group -Direction Inbound -Action Allow -Protocol TCP `
        -LocalPort $p -RemoteAddress LocalSubnet -Profile Private, Domain | Out-Null
      Write-Host "Allowed TCP $p from the local subnet."
    }
    Write-Host 'Start the app with:  npm run dev:lan   then on the phone open http://<this-PC-ip>:5186/?preview=1'
    Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' } | ForEach-Object { Write-Host "  this PC: $($_.IPAddress)  ($($_.InterfaceAlias))" }
    Write-Host 'Reminder: undo with  .\scripts\lan-access.ps1 disable'
  }
  'disable' {
    $rules = Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue
    if ($rules) { $rules | Remove-NetFirewallRule; Write-Host 'Go2 Pocket dev firewall rules removed.' } else { Write-Host 'No Go2 Pocket dev rules were present.' }
  }
  'status' {
    $rules = Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue
    if (-not $rules) { Write-Host 'No Go2 Pocket dev rules: phones on the network cannot reach this PC (adb reverse still works).'; break }
    foreach ($r in $rules) { $pf = $r | Get-NetFirewallPortFilter; Write-Host "$($r.DisplayName): enabled=$($r.Enabled) port=$($pf.LocalPort) profile=$($r.Profile)" }
  }
}
