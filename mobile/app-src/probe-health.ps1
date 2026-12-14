foreach ($u in @('http://192.168.60.98:8765/api/version','http://192.168.60.98:8765/api/status')) {
  try {
    $r = Invoke-WebRequest -Uri $u -TimeoutSec 6 -UseBasicParsing
    Write-Host ("{0} -> {1}" -f $u, $r.StatusCode)
    Write-Host $r.Content.Substring(0, [Math]::Min(260, $r.Content.Length))
  } catch {
    Write-Host ("{0} -> FAIL {1}" -f $u, $_.Exception.Message)
  }
}
