# Test Email Configuration Script
# Usage: .\test-email.ps1

Write-Host "Testing Email Configuration..." -ForegroundColor Cyan

# Check email status
Write-Host "`n1. Checking email service status..." -ForegroundColor Yellow
try {
    $status = Invoke-RestMethod -Uri "http://localhost:3001/api/email/status" -Method GET
    Write-Host "Status: $($status | ConvertTo-Json)" -ForegroundColor $(if ($status.enabled) { "Green" } else { "Red" })
    
    if (-not $status.enabled) {
        Write-Host "ERROR: Email service is not enabled!" -ForegroundColor Red
        Write-Host "Reason: $($status.error)" -ForegroundColor Red
        Write-Host "`nPlease:" -ForegroundColor Yellow
        Write-Host "1. Make sure your .env file has EMAIL_TRANSPORT_JSON configured" -ForegroundColor Yellow
        Write-Host "2. Restart the server: npm run server" -ForegroundColor Yellow
        exit 1
    }
} catch {
    Write-Host "ERROR: Could not connect to server. Is it running?" -ForegroundColor Red
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

# Test email sending
Write-Host "`n2. Testing email sending..." -ForegroundColor Yellow
$testEmail = Read-Host "Enter email address to send test email to"
if ([string]::IsNullOrWhiteSpace($testEmail)) {
    $testEmail = "companymail.bharath@gmail.com"
    Write-Host "Using default: $testEmail" -ForegroundColor Gray
}

try {
    $body = @{ to = $testEmail } | ConvertTo-Json
    $result = Invoke-RestMethod -Uri "http://localhost:3001/api/email/test" -Method POST -Body $body -ContentType "application/json"
    Write-Host "SUCCESS: $($result.message)" -ForegroundColor Green
    Write-Host "Check your inbox at: $testEmail" -ForegroundColor Cyan
} catch {
    Write-Host "ERROR: Failed to send test email" -ForegroundColor Red
    $errorResponse = $_.ErrorDetails.Message | ConvertFrom-Json -ErrorAction SilentlyContinue
    if ($errorResponse) {
        Write-Host "Error: $($errorResponse.error)" -ForegroundColor Red
    } else {
        Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    }
    exit 1
}

Write-Host "`nEmail test completed!" -ForegroundColor Green

