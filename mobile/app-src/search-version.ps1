Set-Location 'D:\B1ceee\B1ceee-model'
Get-ChildItem -Recurse -Include *.py,*.js,*.html,*.txt,*.md -File |
  Where-Object { $_.FullName -notmatch 'release|node_modules|\\\.git' } |
  Select-String -Pattern '2\.3\.18' |
  Select-Object Path, LineNumber, Line |
  Format-Table -AutoSize -Wrap
