// ATool Setup: a real Windows executable for the one-click install.
//
// Finds Node.js 18+, downloads ATool's Node-only bootstrap from the latest
// GitHub release and runs it with the same console, forwarding any arguments.
// Double-click runs it with no arguments and pauses at the end so the result
// can be read. Built at release time with the .NET Framework csc.exe compiler.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

[assembly: System.Reflection.AssemblyTitle("ATool Setup")]
[assembly: System.Reflection.AssemblyDescription("Install ATool from the latest GitHub release")]
[assembly: System.Reflection.AssemblyProduct("ATool")]
[assembly: System.Reflection.AssemblyCompany("ATool")]
[assembly: System.Reflection.AssemblyVersion("0.6.10.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.6.10.0")]

static class Program
{
    const string DefaultBootstrapUrl = "https://github.com/jx-0-rx/ATool/releases/latest/download/atool-bootstrap.mjs";
    const string NodeUrl = "https://nodejs.org/";

    static int Main(string[] args)
    {
        try { Console.Title = "ATool Setup"; } catch { }
        try { Console.OutputEncoding = Encoding.UTF8; } catch { }
        Console.WriteLine("== ATool Setup ==");
        Console.WriteLine("Installs ATool for OpenCode, Claude Code, the Claude app, Codex, the Codex app and Antigravity 2.0/IDE.");
        Console.WriteLine("Node.js 18+ is the only requirement; agy is optional.");
        Console.WriteLine();

        string installedVersion;
        string node = FindNode(out installedVersion);
        if (node == null)
        {
            Console.WriteLine("ATool needs Node.js 18 or newer.");
            if (!string.IsNullOrEmpty(installedVersion)) Console.WriteLine("Found Node.js " + installedVersion + ".");
            Console.WriteLine("Install Node.js from " + NodeUrl + " and run ATool Setup again.");
            OpenBrowser(NodeUrl);
            if (args.Length == 0) Pause();
            return 1;
        }
        Console.WriteLine("Node.js " + installedVersion + ": " + node);

        string url = Environment.GetEnvironmentVariable("ATOOL_SETUP_BOOTSTRAP_URL");
        if (string.IsNullOrEmpty(url)) url = DefaultBootstrapUrl;
        string work = Path.Combine(Path.GetTempPath(), "atool-setup-" + Guid.NewGuid().ToString("N"));
        int code = 1;
        try
        {
            Directory.CreateDirectory(work);
            string bootstrap = Path.Combine(work, "atool-bootstrap.mjs");
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                Environment.GetEnvironmentVariable("ATOOL_SETUP_ALLOW_HTTP") != "1")
            {
                throw new Exception("Refusing insecure HTTP bootstrap URL. Use HTTPS, or set ATOOL_SETUP_ALLOW_HTTP=1 to allow HTTP explicitly.");
            }
            Console.WriteLine("Downloading " + url);
            DownloadBootstrap(url, bootstrap);
            VerifyBootstrap(bootstrap, url);

            StringBuilder arguments = new StringBuilder(Quote(bootstrap));
            foreach (string arg in args) arguments.Append(' ').Append(Quote(arg));
            Console.WriteLine();
            ProcessStartInfo start = new ProcessStartInfo(node, arguments.ToString());
            start.UseShellExecute = false;
            using (Process child = Process.Start(start))
            {
                child.WaitForExit();
                code = child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.WriteLine();
            Console.WriteLine("ATool Setup failed: " + error.Message);
            code = 1;
        }
        finally
        {
            try { Directory.Delete(work, true); } catch { }
        }

        Console.WriteLine();
        if (code == 0) Console.WriteLine("Done. Open a new terminal and run \"atool status\".");
        else Console.WriteLine("ATool could not be installed (exit code " + code + ").");
        if (args.Length == 0 && Environment.GetEnvironmentVariable("ATOOL_SETUP_NO_PAUSE") != "1") Pause();
        return code;
    }

    static IEnumerable<string> NodePaths()
    {
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string explicitPath = Environment.GetEnvironmentVariable("ATOOL_SETUP_NODE");
        if (!string.IsNullOrEmpty(explicitPath) && seen.Add(explicitPath)) yield return explicitPath;
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string part in path.Split(';'))
        {
            string dir = part.Trim().Trim('"');
            if (dir.Length == 0) continue;
            string candidate;
            try { candidate = Path.Combine(dir, "node.exe"); } catch { continue; }
            if (seen.Add(candidate)) yield return candidate;
        }
        string[] extras = new string[]
        {
            Combine(Environment.GetEnvironmentVariable("ProgramFiles"), "nodejs", "node.exe"),
            Combine(Environment.GetEnvironmentVariable("ProgramFiles(x86)"), "nodejs", "node.exe"),
            Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Programs", "nodejs", "node.exe"),
            Combine(Environment.GetEnvironmentVariable("NVM_SYMLINK"), "node.exe"),
            Combine(Environment.GetEnvironmentVariable("APPDATA"), "npm", "node.exe"),
        };
        foreach (string candidate in extras)
        {
            if (!string.IsNullOrEmpty(candidate) && seen.Add(candidate)) yield return candidate;
        }
    }

    static string Combine(string root, params string[] parts)
    {
        if (string.IsNullOrEmpty(root)) return null;
        string value = root;
        foreach (string part in parts) value = Path.Combine(value, part);
        return value;
    }

    static string FindNode(out string version)
    {
        version = "";
        foreach (string candidate in NodePaths())
        {
            if (string.IsNullOrEmpty(candidate) || !File.Exists(candidate)) continue;
            string output = RunCapture(candidate, "-p \"process.versions.node\"");
            if (output == null) continue;
            string text = output.Trim();
            int major;
            if (!int.TryParse(text.Split('.')[0], out major)) continue;
            if (major >= 18)
            {
                version = text;
                return candidate;
            }
            version = text;
        }
        return null;
    }

    static string RunCapture(string file, string arguments)
    {
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(file, arguments);
            start.UseShellExecute = false;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.CreateNoWindow = true;
            using (Process process = Process.Start(start))
            {
                string output = process.StandardOutput.ReadToEnd();
                process.StandardError.ReadToEnd();
                if (!process.WaitForExit(15000))
                {
                    try { process.Kill(); } catch { }
                    return null;
                }
                return process.ExitCode == 0 ? output : null;
            }
        }
        catch
        {
            return null;
        }
    }

    static string Sha256Hex(string file)
    {
        using (SHA256 sha = SHA256.Create())
        using (FileStream stream = File.OpenRead(file))
        {
            byte[] hash = sha.ComputeHash(stream);
            StringBuilder hex = new StringBuilder(hash.Length * 2);
            foreach (byte b in hash) hex.Append(b.ToString("x2"));
            return hex.ToString();
        }
    }

    static string FetchReleaseBootstrapDigest()
    {
        try
        {
            try { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12; } catch { }
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create("https://api.github.com/repos/jx-0-rx/ATool/releases/latest");
            request.UserAgent = "ATool-Setup";
            request.Accept = "application/vnd.github+json";
            request.Timeout = 30000;
            request.ReadWriteTimeout = 30000;
            using (WebResponse response = request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                string json = reader.ReadToEnd();
                Match match = Regex.Match(json,
                    "\"name\"\\s*:\\s*\"atool-bootstrap\\.mjs\"(?:(?!\"name\"\\s*:)[\\s\\S])*?\"digest\"\\s*:\\s*\"sha256:([0-9a-fA-F]{64})\"");
                return match.Success ? match.Groups[1].Value.ToLowerInvariant() : null;
            }
        }
        catch
        {
            return null;
        }
    }

    static void VerifyBootstrap(string file, string url)
    {
        if (url.StartsWith("file://", StringComparison.OrdinalIgnoreCase) || File.Exists(url)) return;
        string expected = Environment.GetEnvironmentVariable("ATOOL_BOOTSTRAP_SHA256");
        if (!string.IsNullOrEmpty(expected))
        {
            expected = expected.Trim().ToLowerInvariant();
            string actual = Sha256Hex(file);
            if (actual != expected) throw new Exception("SHA-256 mismatch for atool-bootstrap.mjs (expected " + expected + ", got " + actual + ").");
            Console.WriteLine("Verified SHA-256 for atool-bootstrap.mjs.");
            return;
        }
        string digest = FetchReleaseBootstrapDigest();
        if (string.IsNullOrEmpty(digest))
        {
            Console.WriteLine("Warning: could not verify bootstrap integrity (release digest unavailable); fetched over HTTPS.");
            return;
        }
        string actualHash = Sha256Hex(file);
        if (actualHash != digest) throw new Exception("SHA-256 mismatch for atool-bootstrap.mjs (release digest).");
        Console.WriteLine("Verified SHA-256 for atool-bootstrap.mjs.");
    }

    static void DownloadBootstrap(string url, string file)
    {
        if (url.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
        {
            File.Copy(new Uri(url).LocalPath, file, true);
            return;
        }
        if (File.Exists(url))
        {
            File.Copy(url, file, true);
            return;
        }
        try { ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12; } catch { }
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.UserAgent = "ATool-Setup/0.6.10";
        request.Timeout = 60000;
        request.ReadWriteTimeout = 60000;
        using (WebResponse response = request.GetResponse())
        using (Stream input = response.GetResponseStream())
        using (FileStream output = File.Create(file))
        {
            input.CopyTo(output);
        }
    }

    static string Quote(string argument)
    {
        if (argument.Length == 0) return "\"\"";
        if (argument.IndexOfAny(new char[] { ' ', '\t', '"', '\n', '\r' }) < 0) return argument;
        StringBuilder result = new StringBuilder();
        result.Append('"');
        int backslashes = 0;
        foreach (char character in argument)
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
            if (backslashes > 0)
            {
                result.Append('\\', backslashes);
                backslashes = 0;
            }
            result.Append(character);
        }
        result.Append('\\', backslashes * 2);
        result.Append('"');
        return result.ToString();
    }

    static void OpenBrowser(string url)
    {
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(url);
            start.UseShellExecute = true;
            Process.Start(start);
        }
        catch { }
    }

    static void Pause()
    {
        Console.WriteLine();
        Console.Write("Press Enter to close...");
        try { Console.ReadLine(); } catch { }
    }
}
