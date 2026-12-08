using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class ClearChatAgentSetup
{
    private const string HostName = "com.specleaf.agent";
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

    [STAThread]
    private static int Main(string[] args)
    {
        string executable = Assembly.GetExecutingAssembly().Location;
        string name = Path.GetFileName(executable);
        if (name.Equals("ClearChatAgentHost.exe", StringComparison.OrdinalIgnoreCase))
            return Relay(Path.GetDirectoryName(executable), args);

        try
        {
            Match download = Regex.Match(name, @"^ClearChat-Agent-Setup-(chrome|edge)-([a-p]{32})(?: \([0-9]+\))?\.exe$", RegexOptions.IgnoreCase);
            if (!download.Success)
                throw new InvalidOperationException("请从 ClearChat 重新下载安装器，保留文件名。");
            string node = FindNode();
            if (node == null)
                throw new InvalidOperationException("本机暂未找到 Node.js。安装 Node.js 后，请重新运行连接程序安装器。");
            Install(executable, download.Groups[1].Value.ToLowerInvariant(), download.Groups[2].Value.ToLowerInvariant(), node);
            MessageBox.Show("连接程序已安装。返回 ClearChat 即可选择仓库或生成草稿。", "ClearChat", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "ClearChat", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string FindNode()
    {
        string[] paths = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator);
        foreach (string entry in paths)
        {
            string folder = entry.Trim().Trim('"');
            if (Path.IsPathRooted(folder))
            {
                string candidate = Path.Combine(folder, "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
        }
        string usual = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        return File.Exists(usual) ? usual : null;
    }

    private static void Install(string executable, string browser, string extensionId, string node)
    {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClearChat", "AgentBridge");
        string version;
        using (var hash = SHA256.Create())
        using (var binary = File.OpenRead(executable))
            version = BitConverter.ToString(hash.ComputeHash(binary)).Replace("-", "").Substring(0, 16);

        string folder = Path.Combine(root, version);
        Directory.CreateDirectory(folder);
        string launcher = Path.Combine(folder, "ClearChatAgentHost.exe");
        if (!File.Exists(launcher)) File.Copy(executable, launcher);
        foreach (string component in new[] { "host", "discovery", "adapters" })
        {
            string hostFile = Path.Combine(folder, "specleaf-agent-" + component + ".mjs");
            if (File.Exists(hostFile)) continue;
            using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("agent-" + component + ".mjs"))
            using (Stream output = File.Create(hostFile))
                resource.CopyTo(output);
        }
        File.WriteAllText(Path.Combine(folder, "node-path.txt"), node, Utf8);

        string escapedPath = launcher.Replace("\\", "\\\\").Replace("\"", "\\\"");
        string manifest = "{\"name\":\"" + HostName + "\",\"description\":\"ClearChat Agent Bridge\",\"path\":\"" +
            escapedPath + "\",\"type\":\"stdio\",\"allowed_origins\":[\"chrome-extension://" + extensionId + "/\"]}";
        string manifestPath = Path.Combine(folder, browser + "-" + extensionId + ".json");
        File.WriteAllText(manifestPath, manifest, Utf8);
        string product = browser == "edge" ? @"Microsoft\Edge" : @"Google\Chrome";
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\" + product + @"\NativeMessagingHosts\" + HostName))
            key.SetValue("", manifestPath, RegistryValueKind.String);
    }

    private static bool ReadAll(Stream stream, byte[] bytes)
    {
        int offset = 0;
        while (offset < bytes.Length)
        {
            int count = stream.Read(bytes, offset, bytes.Length - offset);
            if (count == 0) return false;
            offset += count;
        }
        return true;
    }

    private static void RelayStream(Stream input, Stream output)
    {
        var buffer = new byte[8192];
        int count;
        while ((count = input.Read(buffer, 0, buffer.Length)) != 0)
        {
            output.Write(buffer, 0, count);
            output.Flush();
        }
    }

    private static int Relay(string folder, string[] args)
    {
        try
        {
            var input = Console.OpenStandardInput();
            var header = new byte[4];
            if (!ReadAll(input, header)) return 1;
            int size = BitConverter.ToInt32(header, 0);
            if (size <= 0 || size > 16 * 1024 * 1024) return 1;
            var payload = new byte[size];
            if (!ReadAll(input, payload)) return 1;
            var request = ReadRequest(payload);
            object type;
            object runId;
            bool keepInputOpen = request != null && request.TryGetValue("type", out type) && ("task_run".Equals(type) ||
                ("run".Equals(type) && request.TryGetValue("runId", out runId) && runId is string && !String.IsNullOrEmpty((string)runId)));
            if (request != null && request.TryGetValue("type", out type) && "agent_pick_path".Equals(type))
            {
                object language;
                bool zh = request.TryGetValue("zh", out language) && true.Equals(language);
                try
                {
                    string path = ChooseExecutable(ParentWindow(args), zh);
                    return path == null ? WriteReply(new { ok = false, code = "cancelled" }) : WriteReply(new { ok = true, path = path });
                }
                catch (Exception) { return WriteReply(new { ok = false, code = "picker" }); }
            }
            if (request != null && request.TryGetValue("type", out type) && "task_pick_repo".Equals(type))
            {
                var json = new JavaScriptSerializer();
                object language, directory;
                bool zh = request.TryGetValue("zh", out language) && language is bool && (bool)language;
                string initial = request.TryGetValue("initialDirectory", out directory) ? directory as string : null;
                string selected;
                try { selected = RepositoryPicker.Choose(ParentWindow(args), initial, zh); }
                catch (COMException) { return WriteReply(new { ok = false, code = "picker" }); }
                if (selected == null) return WriteReply(new { ok = false, code = "cancelled" });
                payload = Utf8.GetBytes(json.Serialize(new { type = "task_repo", repository = selected }));
                header = BitConverter.GetBytes(payload.Length);
            }
            string script = Path.Combine(folder, "specleaf-agent-host.mjs");
            string node = File.ReadAllText(Path.Combine(folder, "node-path.txt"), Utf8);
            var start = new ProcessStartInfo(node, "\"" + script + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            using (var child = Process.Start(start))
            {
                var stdin = child.StandardInput.BaseStream;
                stdin.Write(header, 0, header.Length);
                stdin.Write(payload, 0, payload.Length);
                stdin.Flush();
                if (keepInputOpen)
                {
                    var commands = new Thread(delegate()
                    {
                        try { RelayStream(input, stdin); }
                        catch (IOException) { }
                        catch (ObjectDisposedException) { }
                        finally { stdin.Close(); }
                    });
                    commands.IsBackground = true;
                    commands.Start();
                }
                else stdin.Close();
                try
                {
                    RelayStream(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
                    child.WaitForExit();
                    return child.ExitCode;
                }
                finally { stdin.Close(); }
            }
        }
        catch (Exception)
        {
            return 1;
        }
    }

    private static System.Collections.Generic.Dictionary<string, object> ReadRequest(byte[] payload)
    {
        try
        {
            var json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024, RecursionLimit = 16 };
            return json.DeserializeObject(Utf8.GetString(payload)) as System.Collections.Generic.Dictionary<string, object>;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static int WriteReply(object reply)
    {
        byte[] body = Utf8.GetBytes(new JavaScriptSerializer().Serialize(reply));
        byte[] header = BitConverter.GetBytes(body.Length);
        var output = Console.OpenStandardOutput();
        output.Write(header, 0, header.Length);
        output.Write(body, 0, body.Length);
        output.Flush();
        return 0;
    }

    private sealed class DialogOwner : IWin32Window
    {
        public IntPtr Handle { get; private set; }
        public DialogOwner(IntPtr handle) { Handle = handle; }
    }

    private static string ChooseExecutable(IntPtr parent, bool zh)
    {
        using (var dialog = new OpenFileDialog())
        {
            dialog.Title = zh ? "选择本地 Agent 的可执行文件" : "Choose the local agent executable";
            dialog.Filter = zh ? "可执行文件 (*.exe)|*.exe" : "Executables (*.exe)|*.exe";
            dialog.CheckFileExists = true;
            dialog.CheckPathExists = true;
            dialog.RestoreDirectory = true;
            dialog.Multiselect = false;
            var result = parent == IntPtr.Zero ? dialog.ShowDialog() : dialog.ShowDialog(new DialogOwner(parent));
            return result == DialogResult.OK ? dialog.FileName : null;
        }
    }

    private static IntPtr ParentWindow(string[] args)
    {
        foreach (string argument in args)
        {
            const string prefix = "--parent-window=";
            long handle;
            if (argument.StartsWith(prefix, StringComparison.Ordinal) && long.TryParse(argument.Substring(prefix.Length), out handle) && handle > 0)
                return new IntPtr(handle);
        }
        return RepositoryPicker.GetForegroundWindow();
    }
}

internal static class RepositoryPicker
{
    private const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800, NoChangeDirectory = 0x8;
    private const int Cancelled = unchecked((int)0x800704c7);

    [DllImport("user32.dll")]
    internal static extern IntPtr GetForegroundWindow();

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr bind, ref Guid iid, out ShellItem item);

    internal static string Choose(IntPtr parent, string initial, bool zh)
    {
        var dialog = (FileDialog)new FileOpenDialog();
        try
        {
            dialog.SetOptions(PickFolders | ForceFileSystem | PathMustExist | NoChangeDirectory);
            dialog.SetTitle(zh ? "选择本地 Git 仓库" : "Choose a local Git repository");
            dialog.SetOkButtonLabel(zh ? "绑定仓库" : "Link repository");
            if (!String.IsNullOrEmpty(initial) && Directory.Exists(initial))
            {
                ShellItem folder;
                Guid iid = typeof(ShellItem).GUID;
                if (SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out folder) == 0)
                {
                    try { dialog.SetFolder(folder); }
                    finally { Marshal.ReleaseComObject(folder); }
                }
            }
            int status = dialog.Show(parent);
            if (status == Cancelled) return null;
            Marshal.ThrowExceptionForHR(status);
            ShellItem selected = dialog.GetResult();
            try { return selected.GetDisplayName(0x80058000); }
            finally { Marshal.ReleaseComObject(selected); }
        }
        finally { Marshal.ReleaseComObject(dialog); }
    }

    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    // Keep the COM vtable in Windows SDK order through GetResult.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface FileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        uint GetFileTypeIndex();
        uint Advise(IntPtr events);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        uint GetOptions();
        void SetDefaultFolder(ShellItem item);
        void SetFolder(ShellItem item);
        ShellItem GetFolder();
        ShellItem GetCurrentSelection();
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        ShellItem GetResult();
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ShellItem
    {
        void BindToHandler(IntPtr bind, ref Guid handler, ref Guid iid, out IntPtr value);
        ShellItem GetParent();
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetDisplayName(uint name);
    }
}
