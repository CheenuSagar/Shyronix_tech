using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

namespace VinxaLiveDesktop
{
    internal static class Program
    {
        private static readonly Dictionary<string, byte[]> Assets = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        private static HttpListener _listener;
        private static NotifyIcon _trayIcon;
        private static int _port = 4175;
        private static volatile bool _running = true;

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\VinxaLiveDesktopHostMutex", out createdNew))
            {
                if (!createdNew)
                {
                    LaunchAppWindow(_port);
                    return;
                }

                LoadEmbeddedAssets();
                if (!StartHttpServer())
                {
                    MessageBox.Show(
                        "Unable to start local VINXA LIVE desktop host port.",
                        "VINXA LIVE",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                var serverThread = new Thread(ServeLoop) { IsBackground = true };
                serverThread.Start();

                SetupTrayIcon();
                var proc = LaunchAppWindow(_port);
                if (proc != null)
                {
                    var watcher = new Thread(() =>
                    {
                        try
                        {
                            var started = DateTime.UtcNow;
                            proc.WaitForExit();
                            if ((DateTime.UtcNow - started).TotalSeconds >= 3.0)
                            {
                                Shutdown();
                            }
                        }
                        catch
                        {
                            // keep tray active if browser delegated
                        }
                    }) { IsBackground = true };
                    watcher.Start();
                }

                Application.Run();
            }
        }

        private static void SetupTrayIcon()
        {
            Icon appIcon = SystemIcons.Application;
            try
            {
                appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
            }
            catch
            {
            }

            var menu = new ContextMenuStrip();
            menu.Items.Add("Open VINXA LIVE", null, (s, e) => LaunchAppWindow(_port));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Exit", null, (s, e) => Shutdown());

            _trayIcon = new NotifyIcon
            {
                Icon = appIcon,
                Text = "VINXA LIVE — Command Centre",
                ContextMenuStrip = menu,
                Visible = true
            };
            _trayIcon.DoubleClick += (s, e) => LaunchAppWindow(_port);
        }

        private static void Shutdown()
        {
            _running = false;
            if (_listener != null)
            {
                try { _listener.Stop(); } catch { }
                try { _listener.Close(); } catch { }
                _listener = null;
            }
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
                _trayIcon.Dispose();
                _trayIcon = null;
            }
            Application.Exit();
        }

        private static void LoadEmbeddedAssets()
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var stream = asm.GetManifestResourceStream("web.zip"))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("Embedded web bundle missing.");
                }
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (var entry in archive.Entries)
                    {
                        if (string.IsNullOrEmpty(entry.Name)) continue;
                        var key = "/" + entry.FullName.Replace('\\', '/').TrimStart('/');
                        using (var entryStream = entry.Open())
                        using (var ms = new MemoryStream())
                        {
                            entryStream.CopyTo(ms);
                            Assets[key] = ms.ToArray();
                        }
                    }
                }
            }
        }

        private static bool StartHttpServer()
        {
            for (int candidate = 4175; candidate <= 4185; candidate++)
            {
                var listener = new HttpListener();
                listener.Prefixes.Add("http://127.0.0.1:" + candidate + "/");
                try
                {
                    listener.Start();
                    _listener = listener;
                    _port = candidate;
                    return true;
                }
                catch
                {
                    try { listener.Close(); } catch { }
                }
            }
            return false;
        }

        private static void ServeLoop()
        {
            while (_running && _listener != null && _listener.IsListening)
            {
                try
                {
                    var ctx = _listener.GetContext();
                    ThreadPool.QueueUserWorkItem(_ => HandleRequest(ctx));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private static void HandleRequest(HttpListenerContext ctx)
        {
            try
            {
                string reqPath = ctx.Request.Url.AbsolutePath;
                if (string.IsNullOrEmpty(reqPath) || reqPath == "/")
                {
                    reqPath = "/index.html";
                }

                byte[] payload;
                if (!Assets.TryGetValue(reqPath, out payload))
                {
                    reqPath = "/index.html";
                    if (!Assets.TryGetValue(reqPath, out payload))
                    {
                        ctx.Response.StatusCode = 404;
                        ctx.Response.Close();
                        return;
                    }
                }

                ctx.Response.ContentType = GetMimeType(reqPath);
                ctx.Response.ContentLength64 = payload.Length;
                ctx.Response.AddHeader("Cache-Control", reqPath.EndsWith(".html", StringComparison.OrdinalIgnoreCase) ? "no-cache" : "public, max-age=3600");
                ctx.Response.OutputStream.Write(payload, 0, payload.Length);
                ctx.Response.OutputStream.Close();
            }
            catch
            {
                try { ctx.Response.Abort(); } catch { }
            }
        }

        private static string GetMimeType(string filePath)
        {
            string ext = Path.GetExtension(filePath).ToLowerInvariant();
            switch (ext)
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".svg": return "image/svg+xml";
                case ".ico": return "image/x-icon";
                default: return "application/octet-stream";
            }
        }

        private static Process LaunchAppWindow(int port)
        {
            string url = "http://127.0.0.1:" + port + "/";
            string profileDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "VinxaLiveDesktop"
            );
            Directory.CreateDirectory(profileDir);

            string browserPath = FindChromiumBrowser();
            if (!string.IsNullOrEmpty(browserPath))
            {
                var psi = new ProcessStartInfo
                {
                    FileName = browserPath,
                    Arguments = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1320,840 --no-first-run --no-default-browser-check",
                        url,
                        profileDir
                    ),
                    UseShellExecute = false
                };
                return Process.Start(psi);
            }

            return Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
        }

        private static string FindChromiumBrowser()
        {
            string[] candidates =
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe")
            };

            foreach (var c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c))
                {
                    return c;
                }
            }
            return null;
        }
    }
}
