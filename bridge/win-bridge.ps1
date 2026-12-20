param(
  [string]$Port = "COM4",
  [int]$Baud = 115200
)

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WinInput {
  [DllImport("user32.dll")]
  private static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);

  [DllImport("user32.dll")]
  private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  private const uint MOUSEEVENTF_WHEEL = 0x0800;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const byte VK_VOLUME_DOWN = 0xAE;
  private const byte VK_VOLUME_UP = 0xAF;

  public static void Scroll(int delta) {
    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, UIntPtr.Zero);
  }

  public static void VolumeUp() {
    keybd_event(VK_VOLUME_UP, 0, 0, UIntPtr.Zero);
    keybd_event(VK_VOLUME_UP, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }

  public static void VolumeDown() {
    keybd_event(VK_VOLUME_DOWN, 0, 0, UIntPtr.Zero);
    keybd_event(VK_VOLUME_DOWN, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }
}
"@

function Emit-Json {
  param([hashtable]$Payload)
  [Console]::Out.WriteLine(($Payload | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

function Emit-Ports {
  $names = @([System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique)
  if ($names.Count -eq 0) {
    [Console]::Out.WriteLine('{"event":"ports","ports":[]}')
  } elseif ($names.Count -eq 1) {
    $single = ($names[0] | ConvertTo-Json -Compress)
    [Console]::Out.WriteLine("{`"event`":`"ports`",`"ports`":[$single]}")
  } else {
    Emit-Json @{ event = "ports"; ports = $names }
  }
  [Console]::Out.Flush()
}

Emit-Ports

$serial = $null
try {
  $available = @([System.IO.Ports.SerialPort]::GetPortNames())
  if ($available -notcontains $Port) {
    Emit-Json @{
      event = "status"
      status = "COM_NOT_FOUND"
      port = $Port
      message = "$Port was not found on this PC."
    }
  } else {
    $serial = New-Object System.IO.Ports.SerialPort $Port, $Baud, ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
    $serial.NewLine = "`n"
    $serial.ReadTimeout = 50
    $serial.DtrEnable = $true
    $serial.Open()
    Emit-Json @{
      event = "status"
      status = "OPEN_OK"
      port = $Port
      message = "Connected to $Port at $Baud baud."
    }
  }
} catch [System.UnauthorizedAccessException] {
  Emit-Json @{
    event = "status"
    status = "COM_BUSY"
    port = $Port
    message = "$Port is open in another app (such as Arduino IDE Serial Monitor)."
  }
  $serial = $null
} catch {
  Emit-Json @{
    event = "status"
    status = "COM_ERROR"
    port = $Port
    message = $_.Exception.Message
  }
  $serial = $null
}

$stdinTask = [Console]::In.ReadLineAsync()
$running = $true

try {
  while ($running) {
    if ($stdinTask.IsCompleted) {
      $cmd = $stdinTask.Result
      if ($null -eq $cmd) {
        $running = $false
        break
      }
      $cmd = $cmd.Trim()
      switch ($cmd) {
        "SCROLL_UP"   { [WinInput]::Scroll(120) }
        "SCROLL_DOWN" { [WinInput]::Scroll(-120) }
        "VOL_UP"      { [WinInput]::VolumeUp() }
        "VOL_DOWN"    { [WinInput]::VolumeDown() }
        "PORTS"       { Emit-Ports }
        "EXIT"        { $running = $false }
      }
      if ($running) {
        $stdinTask = [Console]::In.ReadLineAsync()
      }
    }

    if ($null -ne $serial -and $serial.IsOpen) {
      try {
        $line = $serial.ReadLine()
        if (-not [string]::IsNullOrWhiteSpace($line)) {
          Emit-Json @{ event = "serial"; line = $line.Trim() }
        }
      } catch [System.TimeoutException] {
        # Expected 50ms poll interval
      } catch {
        Emit-Json @{
          event = "status"
          status = "COM_DISCONNECTED"
          port = $Port
          message = $_.Exception.Message
        }
        try { $serial.Close() } catch {}
        $serial = $null
      }
    } else {
      Start-Sleep -Milliseconds 50
    }
  }
} finally {
  if ($null -ne $serial) {
    try {
      if ($serial.IsOpen) { $serial.Close() }
      $serial.Dispose()
    } catch {}
  }
}
