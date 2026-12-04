using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

namespace VinxaLiveSetup
{
    internal static class Program
    {
        private const string AppName = "VINXA LIVE";
        private const string AppVersion = "1.0.0";
        private const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\VinxaLive";

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            if (args != null && args.Length > 0 && string.Equals(args[0], "--uninstall", StringComparison.OrdinalIgnoreCase))
            {
                RunUninstall();
                return;
            }

            Application.Run(new InstallerForm());
        }

        private static string GetDefaultInstallDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                AppName
            );
        }

        private static string GetStartMenuDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                AppName
            );
        }

        private static string GetDesktopShortcutPath()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                AppName + ".lnk"
            );
        }

        private static void CreateShortcut(string lnkPath, string targetExe, string arguments, string workDir, string iconPath)
        {
            string dir = Path.GetDirectoryName(lnkPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            Type scType = shortcut.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe });
            if (!string.IsNullOrEmpty(arguments))
            {
                scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
            }
            scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workDir });
            if (!string.IsNullOrEmpty(iconPath) && File.Exists(iconPath))
            {
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath + ",0" });
            }
            scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "VINXA LIVE — AI Meeting Intelligence & Command Centre" });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        }

        private static void ExtractResource(string resourceName, string outPath)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var stream = asm.GetManifestResourceStream(resourceName))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("Missing embedded resource: " + resourceName);
                }
                using (var fs = File.Create(outPath))
                {
                    stream.CopyTo(fs);
                }
            }
        }

        private static void StopRunningApp()
        {
            try
            {
                foreach (var p in Process.GetProcessesByName("VINXA LIVE"))
                {
                    try
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    catch { }
                }
            }
            catch { }
        }

        internal static void PerformInstall(string installDir, bool desktopShortcut, bool startMenuShortcut, bool launchAfter)
        {
            StopRunningApp();
            Directory.CreateDirectory(installDir);

            string appExe = Path.Combine(installDir, "VINXA LIVE.exe");
            string iconPath = Path.Combine(installDir, "icon.ico");
            string uninstallExe = Path.Combine(installDir, "Uninstall.exe");

            ExtractResource("VINXA LIVE.exe", appExe);
            ExtractResource("icon.ico", iconPath);
            File.Copy(Application.ExecutablePath, uninstallExe, true);

            if (desktopShortcut)
            {
                CreateShortcut(GetDesktopShortcutPath(), appExe, null, installDir, iconPath);
            }

            if (startMenuShortcut)
            {
                string smDir = GetStartMenuDir();
                CreateShortcut(Path.Combine(smDir, AppName + ".lnk"), appExe, null, installDir, iconPath);
                CreateShortcut(Path.Combine(smDir, "Uninstall " + AppName + ".lnk"), uninstallExe, "--uninstall", installDir, iconPath);
            }

            using (var key = Registry.CurrentUser.CreateSubKey(UninstallRegKey))
            {
                if (key != null)
                {
                    key.SetValue("DisplayName", AppName);
                    key.SetValue("DisplayVersion", AppVersion);
                    key.SetValue("Publisher", "VINXA");
                    key.SetValue("DisplayIcon", iconPath);
                    key.SetValue("InstallLocation", installDir);
                    key.SetValue("UninstallString", "\"" + uninstallExe + "\" --uninstall");
                    key.SetValue("QuietUninstallString", "\"" + uninstallExe + "\" --uninstall");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    key.SetValue("EstimatedSize", 650, RegistryValueKind.DWord);
                }
            }

            if (launchAfter)
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = appExe,
                    WorkingDirectory = installDir,
                    UseShellExecute = true
                });
            }
        }

        private static void RunUninstall()
        {
            var confirm = MessageBox.Show(
                "Are you sure you want to uninstall VINXA LIVE from this PC?",
                "Uninstall VINXA LIVE",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question
            );
            if (confirm != DialogResult.Yes) return;

            StopRunningApp();

            string installDir = GetDefaultInstallDir();
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(UninstallRegKey))
                {
                    if (key != null)
                    {
                        object loc = key.GetValue("InstallLocation");
                        if (loc != null && !string.IsNullOrEmpty(loc.ToString()))
                        {
                            installDir = loc.ToString();
                        }
                    }
                }
            }
            catch { }

            try
            {
                string desktopLnk = GetDesktopShortcutPath();
                if (File.Exists(desktopLnk)) File.Delete(desktopLnk);

                string smDir = GetStartMenuDir();
                if (Directory.Exists(smDir)) Directory.Delete(smDir, true);

                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegKey, false);

                if (Directory.Exists(installDir))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = string.Format("/c ping 127.0.0.1 -n 2 > nul & rmdir /s /q \"{0}\"", installDir),
                        WindowStyle = ProcessWindowStyle.Hidden,
                        CreateNoWindow = true
                    });
                }

                MessageBox.Show("VINXA LIVE has been uninstalled.", "VINXA LIVE", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show("Uninstall error: " + ex.Message, "VINXA LIVE", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private sealed class InstallerForm : Form
        {
            private readonly TextBox _dirBox;
            private readonly CheckBox _desktopChk;
            private readonly CheckBox _startMenuChk;
            private readonly CheckBox _launchChk;
            private readonly ProgressBar _progress;
            private readonly Label _statusLbl;
            private readonly Button _installBtn;
            private readonly Button _cancelBtn;

            public InstallerForm()
            {
                Text = "VINXA LIVE Setup";
                ClientSize = new Size(480, 320);
                FormBorderStyle = FormBorderStyle.FixedDialog;
                MaximizeBox = false;
                StartPosition = FormStartPosition.CenterScreen;
                BackColor = Color.FromArgb(244, 247, 251);
                Font = new Font("Segoe UI", 9.5f);

                try
                {
                    Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                }
                catch { }

                var headerPanel = new Panel
                {
                    Dock = DockStyle.Top,
                    Height = 76,
                    BackColor = Color.White,
                    Padding = new Padding(18, 14, 18, 10)
                };

                var titleLbl = new Label
                {
                    Text = "Install VINXA LIVE (v" + AppVersion + ")",
                    Font = new Font("Segoe UI", 14f, FontStyle.Bold),
                    ForeColor = Color.FromArgb(15, 23, 42),
                    AutoSize = true,
                    Location = new Point(18, 14)
                };

                var subLbl = new Label
                {
                    Text = "AI Meeting Intelligence, Video Call & Command Centre for Windows",
                    Font = new Font("Segoe UI", 9f),
                    ForeColor = Color.FromArgb(71, 85, 105),
                    AutoSize = true,
                    Location = new Point(20, 44)
                };
                headerPanel.Controls.Add(titleLbl);
                headerPanel.Controls.Add(subLbl);
                Controls.Add(headerPanel);

                var pathLbl = new Label
                {
                    Text = "Install Folder:",
                    Location = new Point(20, 94),
                    AutoSize = true
                };
                Controls.Add(pathLbl);

                _dirBox = new TextBox
                {
                    Text = GetDefaultInstallDir(),
                    Location = new Point(20, 116),
                    Width = 350,
                    ReadOnly = false
                };
                Controls.Add(_dirBox);

                var browseBtn = new Button
                {
                    Text = "Browse...",
                    Location = new Point(378, 114),
                    Width = 82,
                    Height = 26
                };
                browseBtn.Click += (s, e) =>
                {
                    using (var fbd = new FolderBrowserDialog { SelectedPath = _dirBox.Text })
                    {
                        if (fbd.ShowDialog() == DialogResult.OK)
                        {
                            _dirBox.Text = Path.Combine(fbd.SelectedPath, AppName);
                        }
                    }
                };
                Controls.Add(browseBtn);

                _desktopChk = new CheckBox
                {
                    Text = "Create Desktop shortcut",
                    Checked = true,
                    AutoSize = true,
                    Location = new Point(20, 154)
                };
                _startMenuChk = new CheckBox
                {
                    Text = "Create Start Menu shortcut",
                    Checked = true,
                    AutoSize = true,
                    Location = new Point(20, 180)
                };
                _launchChk = new CheckBox
                {
                    Text = "Launch VINXA LIVE after installation",
                    Checked = true,
                    AutoSize = true,
                    Location = new Point(20, 206)
                };
                Controls.Add(_desktopChk);
                Controls.Add(_startMenuChk);
                Controls.Add(_launchChk);

                _progress = new ProgressBar
                {
                    Location = new Point(20, 240),
                    Width = 440,
                    Height = 16,
                    Minimum = 0,
                    Maximum = 100,
                    Value = 0
                };
                Controls.Add(_progress);

                _statusLbl = new Label
                {
                    Text = "Ready to install on your PC.",
                    ForeColor = Color.FromArgb(71, 85, 105),
                    AutoSize = true,
                    Location = new Point(20, 264)
                };
                Controls.Add(_statusLbl);

                _installBtn = new Button
                {
                    Text = "Install",
                    Location = new Point(284, 276),
                    Width = 86,
                    Height = 30,
                    BackColor = Color.FromArgb(2, 132, 199),
                    ForeColor = Color.White,
                    FlatStyle = FlatStyle.Flat
                };
                _installBtn.Click += (s, e) => OnInstallClick();
                Controls.Add(_installBtn);

                _cancelBtn = new Button
                {
                    Text = "Cancel",
                    Location = new Point(376, 276),
                    Width = 84,
                    Height = 30
                };
                _cancelBtn.Click += (s, e) => Close();
                Controls.Add(_cancelBtn);
            }

            private void OnInstallClick()
            {
                string targetDir = _dirBox.Text.Trim();
                if (string.IsNullOrEmpty(targetDir))
                {
                    MessageBox.Show("Please select an install folder.", "VINXA LIVE Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }

                _installBtn.Enabled = false;
                _cancelBtn.Enabled = false;
                _progress.Value = 35;
                _statusLbl.Text = "Installing VINXA LIVE & creating shortcuts...";
                Refresh();

                try
                {
                    PerformInstall(targetDir, _desktopChk.Checked, _startMenuChk.Checked, _launchChk.Checked);
                    _progress.Value = 100;
                    _statusLbl.Text = "Installation complete!";
                    Refresh();
                    MessageBox.Show(
                        "VINXA LIVE has been installed successfully!\nYou can launch it anytime from your Desktop or Start Menu.",
                        "VINXA LIVE Setup",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                    Close();
                }
                catch (Exception ex)
                {
                    _installBtn.Enabled = true;
                    _cancelBtn.Enabled = true;
                    _progress.Value = 0;
                    _statusLbl.Text = "Installation failed.";
                    MessageBox.Show("Installation failed: " + ex.Message, "VINXA LIVE Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }
        }
    }
}
