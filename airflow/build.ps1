$ErrorActionPreference = "Stop"

$modelName = "models--nlptown--bert-base-multilingual-uncased-sentiment"
$hfSrc     = "$env:USERPROFILE\.cache\huggingface\hub\$modelName"
$modelDest = "$PSScriptRoot\hf_cache\hub\$modelName"

Write-Host "`n==> Copie du modele BERT depuis le cache local..." -ForegroundColor Cyan

if (Test-Path $hfSrc) {
    Copy-Item -Path $hfSrc -Destination $modelDest -Recurse -Force
    Write-Host "    Modele copie avec succes." -ForegroundColor Green
} else {
    Write-Host "    Cache local introuvable — le modele sera telecharge pendant le build." -ForegroundColor Yellow
}

try {
    Write-Host "`n==> Lancement du docker build..." -ForegroundColor Cyan
    docker build -t amazon-review-airflow "$PSScriptRoot"
} finally {
    Write-Host "`n==> Nettoyage du cache temporaire..." -ForegroundColor Cyan
    if (Test-Path $modelDest) {
        Remove-Item -Recurse -Force $modelDest
    }
    Write-Host "    Nettoyage termine." -ForegroundColor Green
}
