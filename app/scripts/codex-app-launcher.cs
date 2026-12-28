// The program that the Codex app starts instead of its own codex.exe while ATool is
// connected to it. The app only accepts an executable, so ATool compiles this file with the
// C# compiler included in Windows. It hands everything over to codex-app.mjs. Without
// Node.js or ATool it starts the app's own Codex, so the app never depends on ATool.

using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class Launcher
{
    [StructLayout(LayoutKind.Sequential)]
    struct BasicInformation
    {
        public IntPtr ExitStatus, Peb, Affinity, Priority, Id, ParentId;
    }

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int kind, ref BasicInformation info, int size, IntPtr read);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(int access, bool inherit, int id);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    // Windows gives every version of the app its own folder, so ask who started this.
    static string AppCodex()
    {
        var info = new BasicInformation();
        if (NtQueryInformationProcess(Process.GetCurrentProcess().Handle, 0, ref info, Marshal.SizeOf(info), IntPtr.Zero) != 0) return "";
        IntPtr parent = OpenProcess(0x1000, false, info.ParentId.ToInt32());
        if (parent == IntPtr.Zero) return "";
        var name = new StringBuilder(32768);
        int size = name.Capacity;
        bool found = QueryFullProcessImageNameW(parent, 0, name, ref size);
        CloseHandle(parent);
        return found ? Path.Combine(Path.GetDirectoryName(name.ToString()), "resources", "codex.exe") : "";
    }

    // The arguments exactly as they were written, without the name of this program.
    static string Arguments()
    {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        return end <= 0 ? "" : line.Substring(end).Trim();
    }

    static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--atool-connect")
        {
            // Unlike the registry alone, this also tells the open programs about the change.
            Environment.SetEnvironmentVariable("CODEX_CLI_PATH", args[1] == "on" ? Process.GetCurrentProcess().MainModule.FileName : null, EnvironmentVariableTarget.User);
            return 0;
        }

        // node.exe, codex-app.mjs and the codex.exe known when ATool was connected.
        string[] paths = new string[0];
        try { paths = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launcher.txt"), Encoding.UTF8); }
        catch (IOException) { }
        string node = paths.Length > 0 ? paths[0] : "";
        string script = paths.Length > 1 ? paths[1] : "";
        string codex = "";
        foreach (string option in new[] { AppCodex(), Environment.GetEnvironmentVariable("ATOOL_CODEX_REAL"), paths.Length > 2 ? paths[2] : "" })
        {
            if (codex == "" && !string.IsNullOrEmpty(option) && File.Exists(option)) codex = option;
        }
        if (codex == "")
        {
            Console.Error.WriteLine("ATool could not find the Codex app's own codex.exe.");
            return 1;
        }

        bool ready = File.Exists(node) && File.Exists(script);
        string rest = Arguments();
        var start = new ProcessStartInfo(ready ? node : codex, ready ? "\"" + script + "\" --serve " + rest : rest);
        start.UseShellExecute = false;
        start.EnvironmentVariables["ATOOL_CODEX_REAL"] = codex;
        using (Process process = Process.Start(start))
        {
            process.WaitForExit();
            return process.ExitCode;
        }
    }
}
