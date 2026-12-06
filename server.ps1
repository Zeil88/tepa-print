param(
  [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $RootDir "data"
$UploadsDir = Join-Path $DataDir "uploads"
$StateFile = Join-Path $DataDir "state.json"
$FilesIndex = Join-Path $DataDir "files.json"

New-Item -ItemType Directory -Force -Path $UploadsDir | Out-Null

function Get-LanIp {
  try {
    $ips = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
      Where-Object {
        $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
        -not $_.IPAddressToString.StartsWith("127.") -and
        -not $_.IPAddressToString.StartsWith("169.254.")
      }
    if ($ips -and $ips.Count -gt 0) {
      return $ips[0].IPAddressToString
    }
  } catch {}
  return "localhost"
}

function Get-DefaultStateJson {
  $today = (Get-Date).ToString("yyyy-MM-dd")
  $nowIso = (Get-Date).ToUniversalTime().ToString("o")
  $obj = @{
    version = 1
    nextTicket = 4
    ownerCredentials = @{
      username = "admin"
      password = "alkim2026"
    }
    auditLog = @(
      @{
        auditId = "AUD-1001"
        date = $today
        time = "09:15 AM"
        ticket = "#001"
        customer = "Clarissa Gomez"
        source = "Storefront"
        deliveryMethod = "gmail"
        deliveryDetail = "clarissa.gomez@gmail.com"
        service = "Doc Print (Short/A4)"
        amount = 120
        paymentMethod = "Cash / GCash"
        status = "PAID & COMPLETED"
      }
    )
    items = @(
      @{
        id = 1001
        ticket = "#001"
        timestamp = "09:15 AM"
        createdAtIso = $nowIso
        name = "Clarissa Gomez"
        source = "Storefront"
        serviceTag = "Doc Print (Short/A4)"
        qty = 60
        isRush = $false
        deliveryMethod = "gmail"
        deliveryDetail = "clarissa.gomez@gmail.com"
        notes = "Short bond paper, stapled"
        file = $null
        amount = 120
        status = "Completed"
        acknowledged = $true
      },
      @{
        id = 1002
        ticket = "#002"
        timestamp = "09:28 AM"
        createdAtIso = $nowIso
        name = "Juan Dela Cruz"
        source = "QR Scan"
        serviceTag = "A3 Blueprint / Poster"
        qty = 3
        isRush = $false
        deliveryMethod = "messenger"
        deliveryDetail = "Juan Dela Cruz (FB)"
        notes = "Sent PDF via Messenger chat"
        file = $null
        amount = 45
        status = "Serving"
        acknowledged = $true
      },
      @{
        id = 1003
        ticket = "#003"
        timestamp = "09:34 AM"
        createdAtIso = $nowIso
        name = "Ana Reyes"
        source = "QR Scan"
        serviceTag = "Photo / ID Package"
        qty = 1
        isRush = $true
        deliveryMethod = "gmail"
        deliveryDetail = "ana.reyes.ustp@gmail.com"
        notes = "2x2 ID package, white background"
        file = $null
        amount = 60
        status = "Waiting"
        acknowledged = $true
      }
    )
  }
  return ($obj | ConvertTo-Json -Depth 12)
}

if (-not (Test-Path $StateFile)) {
  [System.IO.File]::WriteAllText($StateFile, (Get-DefaultStateJson), [System.Text.Encoding]::UTF8)
}
if (-not (Test-Path $FilesIndex)) {
  [System.IO.File]::WriteAllText($FilesIndex, "{}", [System.Text.Encoding]::UTF8)
}

function Get-MimeType([string]$Path) {
  switch ([System.IO.Path]::GetExtension($Path).ToLowerInvariant()) {
    ".html" { return "text/html; charset=utf-8" }
    ".css"  { return "text/css; charset=utf-8" }
    ".js"   { return "application/javascript; charset=utf-8" }
    ".json" { return "application/json; charset=utf-8" }
    ".png"  { return "image/png" }
    ".jpg"  { return "image/jpeg" }
    ".jpeg" { return "image/jpeg" }
    ".webp" { return "image/webp" }
    ".svg"  { return "image/svg+xml" }
    ".gif"  { return "image/gif" }
    ".pdf"  { return "application/pdf" }
    ".txt"  { return "text/plain; charset=utf-8" }
    ".doc"  { return "application/msword" }
    ".docx" { return "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }
    ".xls"  { return "application/vnd.ms-excel" }
    ".xlsx" { return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }
    ".ppt"  { return "application/vnd.ms-powerpoint" }
    ".pptx" { return "application/vnd.openxmlformats-officedocument.presentationml.presentation" }
    default { return "application/octet-stream" }
  }
}

function Send-HttpResponse {
  param(
    [System.Net.Sockets.NetworkStream]$Stream,
    [int]$StatusCode,
    [string]$StatusText,
    [string]$ContentType,
    [byte[]]$BodyBytes,
    [hashtable]$ExtraHeaders = @{}
  )
  if ($null -eq $BodyBytes) { $BodyBytes = [byte[]]@() }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("HTTP/1.1 $StatusCode $StatusText`r`n")
  [void]$sb.Append("Content-Type: $ContentType`r`n")
  [void]$sb.Append("Content-Length: $($BodyBytes.Length)`r`n")
  [void]$sb.Append("Access-Control-Allow-Origin: *`r`n")
  [void]$sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS`r`n")
  [void]$sb.Append("Access-Control-Allow-Headers: Content-Type, X-File-Id, X-File-Name, X-File-Type`r`n")
  [void]$sb.Append("Cache-Control: no-store`r`n")
  foreach ($k in $ExtraHeaders.Keys) {
    [void]$sb.Append("${k}: $($ExtraHeaders[$k])`r`n")
  }
  [void]$sb.Append("Connection: close`r`n`r`n")
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($sb.ToString())
  $Stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($BodyBytes.Length -gt 0) {
    $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
  }
  $Stream.Flush()
}

function Read-HttpRequest([System.Net.Sockets.NetworkStream]$Stream) {
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 8192
  $headerEnd = -1
  $Stream.ReadTimeout = 10000

  while ($headerEnd -lt 0) {
    $read = $Stream.Read($buf, 0, $buf.Length)
    if ($read -le 0) { return $null }
    $ms.Write($buf, 0, $read)
    $arr = $ms.ToArray()
    for ($i = 0; $i -le $arr.Length - 4; $i++) {
      if ($arr[$i] -eq 13 -and $arr[$i+1] -eq 10 -and $arr[$i+2] -eq 13 -and $arr[$i+3] -eq 10) {
        $headerEnd = $i
        break
      }
    }
    if ($arr.Length -gt 65536 -and $headerEnd -lt 0) { return $null }
  }

  $allBytes = $ms.ToArray()
  $headerStr = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
  $lines = $headerStr -split "`r`n"
  $reqLine = $lines[0] -split " "
  $method = $reqLine[0]
  $rawUrl = $reqLine[1]
  $pathOnly = ($rawUrl -split "\?")[0]

  $contentLength = 0
  $headers = @{}
  for ($i = 1; $i -lt $lines.Length; $i++) {
    $colonIdx = $lines[$i].IndexOf(":")
    if ($colonIdx -gt 0) {
      $hName = $lines[$i].Substring(0, $colonIdx).Trim().ToLowerInvariant()
      $hVal = $lines[$i].Substring($colonIdx + 1).Trim()
      $headers[$hName] = $hVal
      if ($hName -eq "content-length") {
        $contentLength = [int]$hVal
      }
    }
  }

  $bodyStart = $headerEnd + 4
  $bodyMs = New-Object System.IO.MemoryStream
  if ($allBytes.Length -gt $bodyStart) {
    $bodyMs.Write($allBytes, $bodyStart, $allBytes.Length - $bodyStart)
  }

  while ($bodyMs.Length -lt $contentLength) {
    $remaining = $contentLength - [int]$bodyMs.Length
    $toRead = [Math]::Min($buf.Length, $remaining)
    $read = $Stream.Read($buf, 0, $toRead)
    if ($read -le 0) { break }
    $bodyMs.Write($buf, 0, $read)
  }

  return @{
    Method = $method
    RawUrl = $rawUrl
    Path = [System.Uri]::UnescapeDataString($pathOnly)
    Headers = $headers
    BodyBytes = $bodyMs.ToArray()
  }
}

$LanIp = Get-LanIp
$LanUrl = "http://${LanIp}:${Port}"
$Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $Port)
$Listener.Start()

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  TePa-Print LAN Sync & File Server Running!" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Storefront (Homepage) : http://localhost:${Port}/index.html"
Write-Host "  QR Portal (Phones)    : ${LanUrl}/qr.html" -ForegroundColor Yellow
Write-Host "  Shop PC Login         : http://localhost:${Port}/shop.html" -ForegroundColor Cyan
Write-Host "  Default Owner Login   : admin / alkim2026"
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Press Ctrl+C to stop the server."
Write-Host ""

try {
  while ($true) {
    $client = $Listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $req = Read-HttpRequest $stream
      if ($null -eq $req) { continue }

      $method = $req.Method
      $path = $req.Path

      if ($method -eq "OPTIONS") {
        Send-HttpResponse -Stream $stream -StatusCode 204 -StatusText "No Content" -ContentType "text/plain" -BodyBytes @()
        continue
      }

      # API: Health
      if ($method -eq "GET" -and $path -eq "/api/health") {
        $json = (@{ ok = $true; mode = "lan-server"; lanUrl = $LanUrl; port = $Port } | ConvertTo-Json -Compress)
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes($json))
        continue
      }

      # API: Get State
      if ($method -eq "GET" -and $path -eq "/api/state") {
        $bytes = [System.IO.File]::ReadAllBytes($StateFile)
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes $bytes
        continue
      }

      # API: Save Full State
      if ($method -eq "POST" -and $path -eq "/api/state") {
        $bodyText = [System.Text.Encoding]::UTF8.GetString($req.BodyBytes)
        [System.IO.File]::WriteAllText($StateFile, $bodyText, [System.Text.Encoding]::UTF8)
        $resp = '{"ok":true}'
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes($resp))
        continue
      }

      # API: Submit Order Atomically
      if ($method -eq "POST" -and $path -eq "/api/orders") {
        $orderJson = [System.Text.Encoding]::UTF8.GetString($req.BodyBytes)
        $orderObj = $orderJson | ConvertFrom-Json
        $stateObj = ([System.IO.File]::ReadAllText($StateFile, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json

        $nextNum = [int]($stateObj.nextTicket)
        if ($nextNum -lt 1) { $nextNum = 1 }
        $orderObj.ticket = "#" + $nextNum.ToString("D3")
        $stateObj.nextTicket = $nextNum + 1
        $stateObj.version = [int]($stateObj.version) + 1

        $itemsList = New-Object System.Collections.ArrayList
        if ($stateObj.items) {
          foreach ($it in $stateObj.items) { [void]$itemsList.Add($it) }
        }
        [void]$itemsList.Add($orderObj)
        $stateObj.items = $itemsList.ToArray()

        $savedJson = $stateObj | ConvertTo-Json -Depth 14
        [System.IO.File]::WriteAllText($StateFile, $savedJson, [System.Text.Encoding]::UTF8)

        $respObj = @{ ok = $true; order = $orderObj; state = $stateObj }
        $respJson = $respObj | ConvertTo-Json -Depth 14
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes($respJson))
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] NEW ORDER $($orderObj.ticket) - $($orderObj.name) ($($orderObj.deliveryMethod))" -ForegroundColor Green
        continue
      }

      # API: Upload Customer File (Raw Binary Stream)
      if ($method -eq "POST" -and $path -eq "/api/upload") {
        $hdrs = $req.Headers
        $fileId = if ($hdrs.ContainsKey("x-file-id") -and $hdrs["x-file-id"]) { [string]$hdrs["x-file-id"] } else { "file_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
        $fileId = $fileId -replace "[^a-zA-Z0-9_\-]", ""
        $origName = if ($hdrs.ContainsKey("x-file-name") -and $hdrs["x-file-name"]) { [System.Uri]::UnescapeDataString([string]$hdrs["x-file-name"]) } else { "upload.bin" }
        $safeName = $origName -replace "[^a-zA-Z0-9._\- ]", "_"
        $diskName = "${fileId}_${safeName}"
        $diskPath = Join-Path $UploadsDir $diskName

        $rawBytes = $req.BodyBytes
        [System.IO.File]::WriteAllBytes($diskPath, $rawBytes)

        $mimeType = if ($hdrs.ContainsKey("x-file-type") -and $hdrs["x-file-type"]) { [string]$hdrs["x-file-type"] } else { Get-MimeType $origName }

        $indexObj = ([System.IO.File]::ReadAllText($FilesIndex, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
        $indexHt = @{}
        if ($indexObj) {
          foreach ($p in $indexObj.PSObject.Properties) { $indexHt[$p.Name] = $p.Value }
        }
        $meta = @{
          id = $fileId
          name = $origName
          diskName = $diskName
          type = $mimeType
          size = $rawBytes.Length
          url = "/api/files/$fileId"
        }
        $indexHt[$fileId] = $meta
        [System.IO.File]::WriteAllText($FilesIndex, ($indexHt | ConvertTo-Json -Depth 6), [System.Text.Encoding]::UTF8)

        $respJson = $meta | ConvertTo-Json -Compress
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes($respJson))
        Write-Host "[$(Get-Date -Format 'HH:mm:ss')] FILE SYNCED: $origName ($($rawBytes.Length) bytes)" -ForegroundColor Cyan
        continue
      }

      # API: Serve Uploaded File
      if ($method -eq "GET" -and $path.StartsWith("/api/files/")) {
        $reqId = ($path.Substring("/api/files/".Length)) -replace "[^a-zA-Z0-9_\-]", ""
        $indexObj = ([System.IO.File]::ReadAllText($FilesIndex, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
        $meta = $null
        if ($indexObj -and $indexObj.PSObject.Properties[$reqId]) {
          $meta = $indexObj.PSObject.Properties[$reqId].Value
        }
        if ($null -eq $meta) {
          Send-HttpResponse -Stream $stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes("File not found"))
          continue
        }
        $diskPath = Join-Path $UploadsDir $meta.diskName
        if (-not (Test-Path $diskPath)) {
          Send-HttpResponse -Stream $stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes("File missing on disk"))
          continue
        }
        $fileBytes = [System.IO.File]::ReadAllBytes($diskPath)
        $disp = if ($req.RawUrl -match "download=1") { "attachment" } else { "inline" }
        $safeDispName = ([string]$meta.name) -replace '"', ''
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType ([string]$meta.type) -BodyBytes $fileBytes -ExtraHeaders @{
          "Content-Disposition" = "$disp; filename=`"$safeDispName`""
        }
        continue
      }

      # Static File Serving
      if ($path -eq "/" -or $path -eq "") { $path = "/index.html" }
      $relPath = $path.TrimStart("/").Replace("/", "\")
      $fullPath = [System.IO.Path]::GetFullPath((Join-Path $RootDir $relPath))

      if (-not $fullPath.StartsWith($RootDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        Send-HttpResponse -Stream $stream -StatusCode 403 -StatusText "Forbidden" -ContentType "text/plain" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes("Forbidden"))
        continue
      }

      if (Test-Path $fullPath -PathType Leaf) {
        $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
        $mime = Get-MimeType $fullPath
        Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType $mime -BodyBytes $fileBytes
      } else {
        Send-HttpResponse -Stream $stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain" -BodyBytes ([System.Text.Encoding]::UTF8.GetBytes("404 Not Found"))
      }
    } catch {
      Write-Host "Request error: $($_.Exception.Message)" -ForegroundColor DarkYellow
    } finally {
      $client.Close()
    }
  }
} finally {
  $Listener.Stop()
}
