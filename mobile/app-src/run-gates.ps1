Set-Location 'D:\B1ceee\B1ceee-model'
Write-Host '==== frontend checks ===='
$idx = Get-Content index.html -Raw
Write-Host ("navToggle in html: {0}" -f $idx.Contains('navToggle'))
Write-Host ("navScrim in html:  {0}" -f $idx.Contains('navScrim'))
$css = Get-Content css/style.css -Raw
Write-Host ("mobile css block:  {0}" -f $css.Contains('mobile-nav-open'))
$js = Get-Content js/app.js -Raw
Write-Host ("closeMobileNav:    {0}" -f $js.Contains('closeMobileNav'))
Write-Host '==== check-scripts ===='
& python deploy.py check-scripts
Write-Host "check-scripts exit=$LASTEXITCODE"
Write-Host '==== selftest ===='
& python deploy.py selftest
Write-Host "selftest exit=$LASTEXITCODE"
