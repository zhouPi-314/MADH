import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

const PROCESS_CONTROL_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class MadhProcessControl { [DllImport(\"kernel32.dll\", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int processId); [DllImport(\"kernel32.dll\", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle); [DllImport(\"ntdll.dll\")] public static extern int NtSuspendProcess(IntPtr handle); [DllImport(\"ntdll.dll\")] public static extern int NtResumeProcess(IntPtr handle); }'",
  '$rootId=[int]$env:MADH_PROCESS_ROOT',
  '$suspend=$env:MADH_PROCESS_ACTION -eq "suspend"',
  '$processes=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId)',
  'if(-not ($processes | Where-Object ProcessId -eq $rootId)){throw "root process was not found"}',
  '$children=@{}',
  'foreach($process in $processes){$parent=[int]$process.ParentProcessId;if(-not $children.ContainsKey($parent)){$children[$parent]=New-Object System.Collections.Generic.List[int]};$children[$parent].Add([int]$process.ProcessId)}',
  '$ids=New-Object System.Collections.Generic.List[int]',
  'function Add-Descendants([int]$parentId){if($children.ContainsKey($parentId)){foreach($childId in $children[$parentId]){Add-Descendants $childId;$ids.Add($childId)}}}',
  'Add-Descendants $rootId',
  'if($suspend){$ids.Reverse();$ids.Add($rootId)}else{$ids.Insert(0,$rootId)}',
  'foreach($processId in $ids){$handle=[MadhProcessControl]::OpenProcess(0x0800,$false,$processId);if($handle -eq [System.IntPtr]::Zero){if($processId -eq $rootId){throw "could not open root process"};continue};try{$result=if($suspend){[MadhProcessControl]::NtSuspendProcess($handle)}else{[MadhProcessControl]::NtResumeProcess($handle)};if($result -ne 0){throw "process control failed for $processId with status $result"}}finally{[void][MadhProcessControl]::CloseHandle($handle)}}',
].join(';');

export async function setProcessTreePaused(
  rootProcessId: number,
  paused: boolean,
): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('Process suspension is only supported on Windows');
  }
  if (!Number.isInteger(rootProcessId) || rootProcessId < 1) {
    throw new Error('rootProcessId must be a positive integer');
  }

  await execFileAsync(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-Command', PROCESS_CONTROL_SCRIPT],
    {
      env: {
        ...process.env,
        MADH_PROCESS_ROOT: String(rootProcessId),
        MADH_PROCESS_ACTION: paused ? 'suspend' : 'resume',
      },
      timeout: 5_000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    },
  );
}

export async function terminateProcessTree(
  rootProcessId: number,
): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('Process tree termination is only supported on Windows');
  }
  if (!Number.isInteger(rootProcessId) || rootProcessId < 1) {
    throw new Error('rootProcessId must be a positive integer');
  }

  try {
    await execFileAsync(
      path.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'taskkill.exe',
      ),
      ['/PID', String(rootProcessId), '/T', '/F'],
      {
        timeout: 5_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/not found|no running instance|not exist/i.test(message)) {
      throw error;
    }
  }
}
