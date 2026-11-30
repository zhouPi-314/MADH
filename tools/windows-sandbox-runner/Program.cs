using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Madh.SandboxRunner;

internal static class Program
{
    private const uint GenericRead = 0x80000000;
    private const uint GenericWrite = 0x40000000;
    private const uint FileShareRead = 0x00000001;
    private const uint OpenExisting = 3;
    private const uint CreateAlways = 2;
    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const uint CreateSuspended = 0x00000004;
    private const int StartfUseStdHandles = 0x00000100;
    private const uint CreateNoWindow = 0x08000000;
    private const uint WaitTimeout = 0x00000102;
    private const uint Infinite = 0xFFFFFFFF;
    private const uint JobObjectLimitKillOnJobClose = 0x00002000;
    private const int JobObjectExtendedLimitInformationClass = 9;
    private const int ProcThreadAttributeSecurityCapabilities = 0x00020009;
    private const uint FileGenericRead = 0x00120089;
    private const uint FileGenericWrite = 0x00120116;
    private const uint FileGenericExecute = 0x001200A0;
    private const uint DeleteAccess = 0x00010000;

    public static int Main()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (!OperatingSystem.IsWindows())
        {
            Console.Error.WriteLine("Windows sandbox runner requires Windows.");
            return 2;
        }

        try
        {
            return Run();
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
    }

    private static int Run()
    {
        var config = SandboxConfig.FromEnvironment();
        var instruction = Console.In.ReadToEnd();
        var controlDirectory = Path.Combine(
            Path.GetTempPath(),
            "MadhSandbox",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(controlDirectory);

        var inputPath = Path.Combine(controlDirectory, "stdin.txt");
        var outputPath = Path.Combine(controlDirectory, "stdout.txt");
        var errorPath = Path.Combine(controlDirectory, "stderr.txt");
        File.WriteAllText(inputPath, instruction, new UTF8Encoding(false));
        File.WriteAllText(outputPath, string.Empty);
        File.WriteAllText(errorPath, string.Empty);
        if (config.Mode == "native")
        {
            return RunNativeProcess(
                config,
                controlDirectory,
                inputPath,
                outputPath,
                errorPath);
        }

        IntPtr packageSid = IntPtr.Zero;
        var profileCreated = false;
        var workspaceRuleInstalled = false;
        var executableRuleInstalled = false;
        var externalRules = new List<string>();
        var traverseRules = new List<string>();
        var controlRuleInstalled = false;
        IntPtr job = IntPtr.Zero;
        IntPtr attributeList = IntPtr.Zero;
        IntPtr capabilityAttributeData = IntPtr.Zero;
        IntPtr securityCapabilitiesData = IntPtr.Zero;
        IntPtr inputHandle = IntPtr.Zero;
        IntPtr outputHandle = IntPtr.Zero;
        IntPtr errorHandle = IntPtr.Zero;
        ProcessInformation process = default;
        try
        {
            var capabilities = BuildCapabilities(config.Network);
            packageSid = CreateOrOpenProfile(config.Identity, capabilities);
            profileCreated = true;

            var workspaceAccess =
                config.Access == SandboxAccess.Write
                    ? FileGenericRead | FileGenericWrite | FileGenericExecute | DeleteAccess
                    : FileGenericRead | FileGenericExecute;
            AddDirectoryRule(config.Workspace, packageSid, workspaceAccess);
            workspaceRuleInstalled = true;
            var executableRoot = Path.GetDirectoryName(config.Executable);
            if (!string.IsNullOrWhiteSpace(executableRoot))
            {
                try
                {
                    AddDirectoryRule(
                        executableRoot,
                        packageSid,
                        FileGenericRead | FileGenericExecute);
                    executableRuleInstalled = true;
                }
                catch (UnauthorizedAccessException)
                {
                    // Protected system directories already expose the
                    // AppContainer-compatible executable ACLs.
                }
            }
            if (!string.IsNullOrWhiteSpace(config.ToolRoot))
            {
                try
                {
                    AddTraverseRules(config.ToolRoot, packageSid, traverseRules);
                    AddDirectoryRule(
                        config.ToolRoot,
                        packageSid,
                        FileGenericRead | FileGenericExecute);
                    externalRules.Add(config.ToolRoot);
                }
                catch (UnauthorizedAccessException)
                {
                    // MSIX-managed tools already carry protected ACLs that
                    // AppContainers must not mutate.
                }
            }
            AddDirectoryRule(
                controlDirectory,
                packageSid,
                FileGenericRead | FileGenericWrite | FileGenericExecute | DeleteAccess);
            controlRuleInstalled = true;
            foreach (var extraPath in config.ReadOnlyPaths)
            {
                AddTraverseRules(extraPath, packageSid, traverseRules);
                AddDirectoryRule(
                    extraPath,
                    packageSid,
                    FileGenericRead | FileGenericExecute);
                externalRules.Add(extraPath);
            }
            foreach (var extraPath in config.ReadWritePaths)
            {
                AddTraverseRules(extraPath, packageSid, traverseRules);
                AddDirectoryRule(
                    extraPath,
                    packageSid,
                    FileGenericRead | FileGenericWrite | FileGenericExecute | DeleteAccess);
                externalRules.Add(extraPath);
            }

            inputHandle = OpenInheritableFile(inputPath, GenericRead, OpenExisting);
            outputHandle = OpenInheritableFile(outputPath, GenericWrite, CreateAlways);
            errorHandle = OpenInheritableFile(errorPath, GenericWrite, CreateAlways);
            attributeList = CreateSecurityCapabilities(
                packageSid,
                capabilities,
                out capabilityAttributeData,
                out securityCapabilitiesData);

            var startup = new StartupInfoEx
            {
                StartupInfo = new StartupInfo
                {
                    cb = Marshal.SizeOf<StartupInfoEx>(),
                    dwFlags = StartfUseStdHandles,
                    hStdInput = inputHandle,
                    hStdOutput = outputHandle,
                    hStdError = errorHandle,
                },
                lpAttributeList = attributeList,
            };
            var commandLine = new StringBuilder(
                QuoteArgument(config.Executable) + FormatArguments(config.Args));

            if (!CreateProcessW(
                    null,
                    commandLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    ExtendedStartupInfoPresent | CreateSuspended | CreateNoWindow,
                    IntPtr.Zero,
                    config.Cwd,
                    ref startup,
                    out process))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero ||
                !ConfigureKillOnClose(job) ||
                !AssignProcessToJobObject(job, process.hProcess))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            if (ResumeThread(process.hThread) == uint.MaxValue)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            CloseHandle(process.hThread);
            process.hThread = IntPtr.Zero;
            var wait = WaitForSingleObject(process.hProcess, config.TimeoutMs);
            if (wait == WaitTimeout)
            {
                TerminateJobObject(job, 124);
                WaitForSingleObject(process.hProcess, 2_000);
            }

            GetExitCodeProcess(process.hProcess, out var exitCode);
            if (wait == WaitTimeout)
            {
                exitCode = 124;
            }

            CloseHandle(process.hProcess);
            process.hProcess = IntPtr.Zero;
            CloseHandle(inputHandle);
            inputHandle = IntPtr.Zero;
            CloseHandle(outputHandle);
            outputHandle = IntPtr.Zero;
            CloseHandle(errorHandle);
            errorHandle = IntPtr.Zero;

            var stdout = ReadSharedText(outputPath);
            var stderr = ReadSharedText(errorPath);
            if (stdout.Length > 0)
            {
                Console.Out.Write(stdout);
            }
            if (stderr.Length > 0)
            {
                Console.Error.Write(stderr);
            }
            return unchecked((int)exitCode);
        }
        finally
        {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (inputHandle != IntPtr.Zero) CloseHandle(inputHandle);
            if (outputHandle != IntPtr.Zero) CloseHandle(outputHandle);
            if (errorHandle != IntPtr.Zero) CloseHandle(errorHandle);
            if (job != IntPtr.Zero) CloseHandle(job);
            if (attributeList != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(attributeList);
                Marshal.FreeHGlobal(attributeList);
            }
            if (capabilityAttributeData != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(capabilityAttributeData);
            }
            if (securityCapabilitiesData != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(securityCapabilitiesData);
            }
            if (workspaceRuleInstalled)
            {
                RemoveDirectoryRule(config.Workspace, packageSid);
            }
            if (executableRuleInstalled &&
                !string.IsNullOrWhiteSpace(
                    Path.GetDirectoryName(config.Executable)))
            {
                RemoveDirectoryRule(
                    Path.GetDirectoryName(config.Executable)!,
                    packageSid);
            }
            if (controlRuleInstalled)
            {
                RemoveDirectoryRule(controlDirectory, packageSid);
            }
            foreach (var extraPath in externalRules)
            {
                RemoveDirectoryRule(extraPath, packageSid);
            }
            foreach (var ancestor in traverseRules)
            {
                RemoveDirectoryRule(ancestor, packageSid);
            }
            if (profileCreated && packageSid != IntPtr.Zero)
            {
                DeleteAppContainerProfile(config.Identity);
            }
            if (packageSid != IntPtr.Zero) LocalFree(packageSid);
            try
            {
                Directory.Delete(controlDirectory, true);
            }
            catch
            {
                // The task result should not be discarded because diagnostic
                // temp files could not be removed immediately.
            }
        }
    }

    private static int RunNativeProcess(
        SandboxConfig config,
        string controlDirectory,
        string inputPath,
        string outputPath,
        string errorPath)
    {
        IntPtr job = IntPtr.Zero;
        IntPtr inputHandle = IntPtr.Zero;
        IntPtr outputHandle = IntPtr.Zero;
        IntPtr errorHandle = IntPtr.Zero;
        ProcessInformation process = default;
        try
        {
            inputHandle = OpenInheritableFile(inputPath, GenericRead, OpenExisting);
            outputHandle = OpenInheritableFile(outputPath, GenericWrite, CreateAlways);
            errorHandle = OpenInheritableFile(errorPath, GenericWrite, CreateAlways);
            var startup = new StartupInfo
            {
                cb = Marshal.SizeOf<StartupInfo>(),
                dwFlags = StartfUseStdHandles,
                hStdInput = inputHandle,
                hStdOutput = outputHandle,
                hStdError = errorHandle,
            };
            var commandLine = new StringBuilder(
                QuoteArgument(config.Executable) + FormatArguments(config.Args));
            if (!CreateProcessNative(
                    null,
                    commandLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    CreateSuspended | CreateNoWindow,
                    IntPtr.Zero,
                    config.Cwd,
                    ref startup,
                    out process))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero ||
                !ConfigureKillOnClose(job) ||
                !AssignProcessToJobObject(job, process.hProcess))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            if (ResumeThread(process.hThread) == uint.MaxValue)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            CloseHandle(process.hThread);
            process.hThread = IntPtr.Zero;
            var wait = WaitForSingleObject(process.hProcess, config.TimeoutMs);
            if (wait == WaitTimeout)
            {
                TerminateJobObject(job, 124);
                WaitForSingleObject(process.hProcess, 2_000);
            }
            GetExitCodeProcess(process.hProcess, out var exitCode);
            if (wait == WaitTimeout) exitCode = 124;
            CloseHandle(process.hProcess);
            process.hProcess = IntPtr.Zero;
            CloseHandle(job);
            job = IntPtr.Zero;
            foreach (var handle in new[] { inputHandle, outputHandle, errorHandle })
            {
                CloseHandle(handle);
            }
            inputHandle = outputHandle = errorHandle = IntPtr.Zero;
            var stdout = ReadSharedText(outputPath);
            var stderr = ReadSharedText(errorPath);
            if (stdout.Length > 0) Console.Out.Write(stdout);
            if (stderr.Length > 0) Console.Error.Write(stderr);
            return unchecked((int)exitCode);
        }
        finally
        {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (inputHandle != IntPtr.Zero) CloseHandle(inputHandle);
            if (outputHandle != IntPtr.Zero) CloseHandle(outputHandle);
            if (errorHandle != IntPtr.Zero) CloseHandle(errorHandle);
            if (job != IntPtr.Zero) CloseHandle(job);
            try { Directory.Delete(controlDirectory, true); } catch { }
        }
    }

    private static IntPtr CreateOrOpenProfile(
        string identity,
        IReadOnlyList<IntPtr> capabilities)
    {
        var capabilityAttributes = capabilities
            .Select((sid) => new SidAndAttributes
            {
                Sid = sid,
                Attributes = 0x00000004,
            })
            .ToArray();
        var result = CreateAppContainerProfile(
            identity,
            identity,
            "MADH isolated Agent workspace",
            capabilityAttributes.Length == 0 ? null : capabilityAttributes,
            (uint)capabilityAttributes.Length,
            out var sid);
        if (result >= 0)
        {
            return sid;
        }
        if (result != unchecked((int)0x800700B7))
        {
            Marshal.ThrowExceptionForHR(result);
        }
        var derive = DeriveAppContainerSidFromAppContainerName(identity, out sid);
        Marshal.ThrowExceptionForHR(derive);
        return sid;
    }

    private static IReadOnlyList<IntPtr> BuildCapabilities(string network)
    {
        if (network != "allow")
        {
            return Array.Empty<IntPtr>();
        }
        if (!DeriveCapabilitySidsFromName(
                "internetClient",
                out var groupSids,
                out var groupCount,
                out var capabilitySids,
                out var capabilityCount))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        for (var index = 0; index < groupCount; index++)
        {
            LocalFree(Marshal.ReadIntPtr(groupSids, index * IntPtr.Size));
        }
        if (groupSids != IntPtr.Zero) LocalFree(groupSids);
        var result = new List<IntPtr>();
        for (var index = 0; index < capabilityCount; index++)
        {
            result.Add(Marshal.ReadIntPtr(capabilitySids, index * IntPtr.Size));
        }
        if (capabilitySids != IntPtr.Zero) LocalFree(capabilitySids);
        return result;
    }

    private static void AddDirectoryRule(
        string directory,
        IntPtr sid,
        uint accessMask,
        bool inherit = true)
    {
        var info = new DirectoryInfo(directory);
        var security = info.GetAccessControl(AccessControlSections.Access);
        var rule = new FileSystemAccessRule(
            new SecurityIdentifier(sid),
            (FileSystemRights)accessMask,
            inherit
                ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit
                : InheritanceFlags.None,
            PropagationFlags.None,
            AccessControlType.Allow);
        security.AddAccessRule(rule);
        info.SetAccessControl(security);
    }

    private static void RemoveDirectoryRule(string directory, IntPtr sid)
    {
        try
        {
            var info = new DirectoryInfo(directory);
            var security = info.GetAccessControl(AccessControlSections.Access);
            security.PurgeAccessRules(new SecurityIdentifier(sid));
            info.SetAccessControl(security);
        }
        catch
        {
            // Cleanup is best effort after the contained process has stopped.
        }
    }

    private static void AddTraverseRules(
        string target,
        IntPtr sid,
        ICollection<string> installed)
    {
        if (string.Equals(
                Path.GetPathRoot(target),
                "C:\\",
                StringComparison.OrdinalIgnoreCase))
        {
            return;
        }
        var current = Path.GetDirectoryName(Path.GetFullPath(target));
        while (!string.IsNullOrWhiteSpace(current))
        {
            try
            {
                AddDirectoryRule(current, sid, FileGenericExecute, false);
                installed.Add(current);
            }
            catch (UnauthorizedAccessException)
            {
                // Protected ancestors already provide the required traversal
                // semantics or cannot be weakened by this user.
            }
            var parent = Path.GetDirectoryName(current);
            if (parent == current) break;
            current = parent;
        }
    }

    private static IntPtr OpenInheritableFile(
        string path,
        uint access,
        uint creation)
    {
        var security = new SecurityAttributes
        {
            nLength = Marshal.SizeOf<SecurityAttributes>(),
            bInheritHandle = true,
        };
        var handle = CreateFileW(
            path,
            access,
            FileShareRead,
            ref security,
            creation,
            0,
            IntPtr.Zero);
        if (handle == new IntPtr(-1))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        return handle;
    }

    private static string ReadSharedText(string path)
    {
        using var stream = new FileStream(
            path,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete);
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        var bytes = buffer.ToArray();
        if (bytes.Length == 0)
        {
            return string.Empty;
        }

        if (bytes.Length >= 3 &&
            bytes[0] == 0xEF &&
            bytes[1] == 0xBB &&
            bytes[2] == 0xBF)
        {
            return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
        }
        if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
        {
            return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
        }
        if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
        {
            return Encoding.BigEndianUnicode.GetString(
                bytes,
                2,
                bytes.Length - 2);
        }

        try
        {
            return new UTF8Encoding(
                encoderShouldEmitUTF8Identifier: false,
                throwOnInvalidBytes: true).GetString(bytes);
        }
        catch (DecoderFallbackException)
        {
            var codePage = CultureInfo.CurrentCulture.TextInfo.ANSICodePage;
            return Encoding.GetEncoding(codePage).GetString(bytes);
        }
    }

    private static IntPtr CreateSecurityCapabilities(
        IntPtr packageSid,
        IReadOnlyList<IntPtr> capabilities,
        out IntPtr capabilityArray,
        out IntPtr securityData)
    {
        var count = 1;
        var size = IntPtr.Zero;
        _ = InitializeProcThreadAttributeList(
            IntPtr.Zero,
            count,
            0,
            ref size);
        var list = Marshal.AllocHGlobal((int)size);
        if (!InitializeProcThreadAttributeList(list, count, 0, ref size))
        {
            Marshal.FreeHGlobal(list);
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        capabilityArray =
            capabilities.Count == 0
                ? IntPtr.Zero
                : Marshal.AllocHGlobal(
                    capabilities.Count * Marshal.SizeOf<SidAndAttributes>());
        for (var index = 0; index < capabilities.Count; index++)
        {
            Marshal.StructureToPtr(
                new SidAndAttributes
                {
                    Sid = capabilities[index],
                    Attributes = 0x00000004,
                },
                IntPtr.Add(
                    capabilityArray,
                    index * Marshal.SizeOf<SidAndAttributes>()),
                false);
        }
        var security = new SecurityCapabilities
        {
            AppContainerSid = packageSid,
            Capabilities = capabilityArray,
            CapabilityCount = (uint)capabilities.Count,
        };
        var securitySize = Marshal.SizeOf<SecurityCapabilities>();
        securityData = Marshal.AllocHGlobal(securitySize);
        Marshal.StructureToPtr(security, securityData, false);
        if (!UpdateProcThreadAttribute(
                list,
                0,
                new IntPtr(ProcThreadAttributeSecurityCapabilities),
                securityData,
                new IntPtr(securitySize),
                IntPtr.Zero,
                IntPtr.Zero))
        {
            var error = Marshal.GetLastWin32Error();
            DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(securityData);
            securityData = IntPtr.Zero;
            Marshal.FreeHGlobal(list);
            throw new Win32Exception(error);
        }
        return list;
    }

    private static IntPtr CreateJobObject(IntPtr attributes, string? name) =>
        CreateJobObjectW(attributes, name);

    private static bool ConfigureKillOnClose(IntPtr job)
    {
        var info = new JobObjectExtendedLimitInformation
        {
            BasicLimitInformation = new JobObjectBasicLimitInformation
            {
                LimitFlags = JobObjectLimitKillOnJobClose,
            },
        };
        var size = Marshal.SizeOf<JobObjectExtendedLimitInformation>();
        var pointer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(info, pointer, false);
            return SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformationClass,
                pointer,
                (uint)size);
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private static string QuoteArgument(string value)
    {
        if (value.Length > 0 && !value.Any(char.IsWhiteSpace) && !value.Contains('"'))
        {
            return value;
        }
        var result = new StringBuilder("\"");
        var backslashes = 0;
        foreach (var character in value)
        {
            if (character == '\\')
            {
                backslashes++;
                continue;
            }
            if (character == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }
            result.Append('\\', backslashes);
            backslashes = 0;
            result.Append(character);
        }
        result.Append('\\', backslashes * 2);
        result.Append('"');
        return result.ToString();
    }

    private static string FormatArguments(IReadOnlyList<string> args) =>
        args.Count == 0
            ? string.Empty
            : " " + string.Join(" ", args.Select(QuoteArgument));

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int infoClass,
        IntPtr info,
        uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateFileW(
        string fileName,
        uint desiredAccess,
        uint shareMode,
        ref SecurityAttributes securityAttributes,
        uint creationDisposition,
        uint flagsAndAttributes,
        IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(
        IntPtr attributeList,
        int attributeCount,
        int flags,
        ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(
        IntPtr attributeList,
        uint flags,
        IntPtr attribute,
        IntPtr value,
        IntPtr size,
        IntPtr previousValue,
        IntPtr returnSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void DeleteProcThreadAttributeList(IntPtr attributeList);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string? applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref StartupInfoEx startupInfo,
        out ProcessInformation processInformation);

    [DllImport(
        "kernel32.dll",
        EntryPoint = "CreateProcessW",
        CharSet = CharSet.Unicode,
        SetLastError = true)]
    private static extern bool CreateProcessNative(
        string? applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref StartupInfo startupInfo,
        out ProcessInformation processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int CreateAppContainerProfile(
        string appContainerName,
        string displayName,
        string description,
        [In] SidAndAttributes[]? capabilities,
        uint capabilityCount,
        out IntPtr appContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeriveAppContainerSidFromAppContainerName(
        string appContainerName,
        out IntPtr appContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeleteAppContainerProfile(string appContainerName);

    [DllImport("kernelbase.dll", CharSet = CharSet.Unicode)]
    private static extern bool DeriveCapabilitySidsFromName(
        string capabilityName,
        out IntPtr groupSids,
        out uint groupSidCount,
        out IntPtr capabilitySids,
        out uint capabilitySidCount);

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        [MarshalAs(UnmanagedType.Bool)]
        public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public StartupInfo StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectExtendedLimitInformation
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    private enum SandboxAccess
    {
        Read,
        Write,
    }

    private sealed record SandboxConfig(
        string Mode,
        string Identity,
        string Workspace,
        SandboxAccess Access,
        string Network,
        string Cwd,
        uint TimeoutMs,
        string Executable,
        IReadOnlyList<string> Args,
        string? ToolRoot,
        IReadOnlyList<string> ReadOnlyPaths,
        IReadOnlyList<string> ReadWritePaths)
    {
        public static SandboxConfig FromEnvironment()
        {
            var argsJson = Required("MADH_SANDBOX_ARGS_JSON");
            var args = JsonSerializer.Deserialize<string[]>(argsJson)
                       ?? Array.Empty<string>();
            var access = Required("MADH_SANDBOX_ACCESS");
            return new SandboxConfig(
                Environment.GetEnvironmentVariable("MADH_SANDBOX_MODE") ??
                    "appcontainer",
                Required("MADH_SANDBOX_IDENTITY"),
                Path.GetFullPath(Required("MADH_SANDBOX_WORKSPACE")),
                access == "write" ? SandboxAccess.Write : SandboxAccess.Read,
                Required("MADH_SANDBOX_NETWORK"),
                Path.GetFullPath(Required("MADH_SANDBOX_CWD")),
                uint.Parse(Required("MADH_SANDBOX_TIMEOUT_MS")),
                Path.GetFullPath(Required("MADH_SANDBOX_EXECUTABLE")),
                args,
                OptionalPath("MADH_SANDBOX_TOOL_ROOT"),
                DeserializePaths("MADH_SANDBOX_READ_ONLY_PATHS_JSON"),
                DeserializePaths("MADH_SANDBOX_READ_WRITE_PATHS_JSON"));
        }

        private static string Required(string name) =>
            Environment.GetEnvironmentVariable(name)
            ?? throw new InvalidOperationException($"Missing {name}");

        private static string? OptionalPath(string name)
        {
            var value = Environment.GetEnvironmentVariable(name);
            return string.IsNullOrWhiteSpace(value)
                ? null
                : Path.GetFullPath(value);
        }

        private static IReadOnlyList<string> DeserializePaths(string name)
        {
            var value = Environment.GetEnvironmentVariable(name);
            if (string.IsNullOrWhiteSpace(value))
            {
                return Array.Empty<string>();
            }
            return (JsonSerializer.Deserialize<string[]>(value) ??
                    Array.Empty<string>())
                .Where((item) => !string.IsNullOrWhiteSpace(item))
                .Select(Path.GetFullPath)
                .ToArray();
        }
    }
}
