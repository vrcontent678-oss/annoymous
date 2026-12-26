// Annoymous Setup. The same program is the installer (with the app packed inside) and the uninstaller (without it).
// It works for the current user only and never asks for administrator rights. It never touches UserData,
// except when the user unticks "Keep my profiles and logins" while uninstalling.
// Quiet use: Annoymous-Setup.exe /S [/D=folder]     Uninstall.exe /S     (/noshortcuts leaves the shortcuts alone)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("Annoymous Setup")]
[assembly: AssemblyProduct("Annoymous")]
[assembly: AssemblyCompany("Annoymous")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

static class Setup
{
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Annoymous";
    static readonly Assembly Me = Assembly.GetExecutingAssembly();
    static readonly string Version = Me.GetName().Version.ToString(3);
    static bool shortcuts = true;

    static Stream Res(string name) { return Me.GetManifestResourceStream(name); }
    static string Exe(string root) { return Path.Combine(root, "app", "Annoymous.exe"); }

    [STAThread]
    static int Main(string[] args)
    {
        bool quiet = args.Any(a => a.Equals("/S", StringComparison.OrdinalIgnoreCase));
        shortcuts = !args.Any(a => a.Equals("/noshortcuts", StringComparison.OrdinalIgnoreCase));
        string dir = args.Where(a => a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase)).Select(a => a.Substring(3)).FirstOrDefault();
        // A mistyped option must not quietly install somewhere else.
        string odd = args.FirstOrDefault(a => !a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase) && !a.Equals("/S", StringComparison.OrdinalIgnoreCase) && !a.Equals("/noshortcuts", StringComparison.OrdinalIgnoreCase));
        if (odd != null || (dir != null && !Path.IsPathRooted(dir))) return 2;
        bool installing = Res("app.zip") != null;
        if (!installing && dir == null) return StartUninstallCopy(args);
        try
        {
            if (quiet)
            {
                if (installing) Install(Choose(dir ?? DefaultFolder()), true, null); else Uninstall(dir, true);
                return 0;
            }
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        new SetupWindow(installing, dir ?? DefaultFolder()).Run();
        return 0;
    }

    // ---- install ----------------------------------------------------------------------------------------

    static string DefaultFolder()
    {
        // Next to existing data (a portable copy), then the last place it was installed, then the usual place.
        string here = Path.GetDirectoryName(Me.Location);
        if (Directory.Exists(Path.Combine(here, "UserData")) && File.Exists(Exe(here))) return here;
        using (var k = Registry.CurrentUser.OpenSubKey(Key))
        {
            string old = k == null ? null : k.GetValue("InstallLocation") as string;
            if (!string.IsNullOrEmpty(old) && Directory.Exists(old)) return old;
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Annoymous");
    }

    // A folder with other things in it gets a folder of its own for the app.
    public static string Choose(string dir)
    {
        if (!Path.IsPathRooted(dir)) throw new Exception("Choose a full folder path.");
        dir = Path.GetFullPath(dir);
        bool ours = File.Exists(Exe(dir)) || !Directory.Exists(dir) || !Directory.EnumerateFileSystemEntries(dir).Any() || Directory.Exists(Path.Combine(dir, "UserData"));
        return ours && Path.GetPathRoot(dir) != dir ? dir.TrimEnd('\\') : Path.Combine(dir, "Annoymous");
    }

    public static void CheckClosed(string root)
    {
        string app = Path.Combine(root, "app") + "\\";
        foreach (var p in Process.GetProcessesByName("Annoymous"))
        {
            string file = null;
            try { file = p.MainModule.FileName; } catch { }
            if (file != null && file.StartsWith(app, StringComparison.OrdinalIgnoreCase)) throw new Exception("Annoymous is open. Close it, then try again.");
        }
    }

    public static void Install(string root, bool desktop, Action<double> progress)
    {
        CheckClosed(root);
        string app = Path.Combine(root, "app"), fresh = app + ".new", old = app + ".old";
        using (var zipped = Res("app.zip"))
        {
            // A half-downloaded or altered setup file stops here, before anything is written.
            string want = new StreamReader(Res("app.sha256")).ReadToEnd().Trim();
            using (var sha = SHA256.Create())
                if (!BitConverter.ToString(sha.ComputeHash(zipped)).Replace("-", "").Equals(want, StringComparison.OrdinalIgnoreCase)) throw new Exception("This setup file is damaged. Get a new copy.");
            zipped.Position = 0;
            try
            {
                using (var zip = new ZipArchive(zipped, ZipArchiveMode.Read))
                {
                    long total = zip.Entries.Sum(e => e.Length), done = 0;
                    if (new DriveInfo(Path.GetPathRoot(root)).AvailableFreeSpace < total + 200000000) throw new Exception("There is not enough free space on this drive. Annoymous needs about 600 MB.");
                    Directory.CreateDirectory(root);
                    Wipe(fresh);
                    var buffer = new byte[1 << 18];
                    foreach (var e in zip.Entries)
                    {
                        string to = Path.GetFullPath(Path.Combine(fresh, e.FullName.Replace('/', '\\')));
                        if (!to.StartsWith(fresh + "\\", StringComparison.OrdinalIgnoreCase)) throw new Exception("This setup file is damaged. Get a new copy.");
                        if (to.EndsWith("\\")) { Directory.CreateDirectory(to); continue; }
                        Directory.CreateDirectory(Path.GetDirectoryName(to));
                        using (var from = e.Open()) using (var file = File.Create(to))
                            for (int n; (n = from.Read(buffer, 0, buffer.Length)) > 0;) { file.Write(buffer, 0, n); done += n; if (progress != null) progress((double)done / total); }
                    }
                }
                // Swap the new version in. If that fails, the old one goes back.
                Wipe(old);
                if (Directory.Exists(app)) Patient(() => Directory.Move(app, old));
                try { Patient(() => Directory.Move(fresh, app)); } catch { if (Directory.Exists(old)) Directory.Move(old, app); throw; }
            }
            catch (UnauthorizedAccessException) { TryWipe(fresh); throw new Exception("Windows does not allow writing to this folder. Choose another one."); }
            catch { TryWipe(fresh); throw; }
            TryWipe(old);
        }
        using (var from = Res("uninstall.exe")) using (var to = File.Create(Path.Combine(root, "Uninstall.exe"))) from.CopyTo(to);
        if (shortcuts)
        {
            Shortcut(StartMenu, root);
            if (desktop) Shortcut(Desktop, root);
        }
        using (var k = Registry.CurrentUser.CreateSubKey(Key))
        {
            k.SetValue("DisplayName", "Annoymous"); k.SetValue("DisplayVersion", Version); k.SetValue("Publisher", "Annoymous");
            k.SetValue("DisplayIcon", Exe(root)); k.SetValue("InstallLocation", root);
            k.SetValue("UninstallString", "\"" + Path.Combine(root, "Uninstall.exe") + "\"");
            k.SetValue("QuietUninstallString", "\"" + Path.Combine(root, "Uninstall.exe") + "\" /S");
            k.SetValue("EstimatedSize", (int)(new DirectoryInfo(app).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) / 1024), RegistryValueKind.DWord);
            k.SetValue("NoModify", 1); k.SetValue("NoRepair", 1);
        }
    }

    public static void Launch(string root) { Process.Start(new ProcessStartInfo(Exe(root)) { WorkingDirectory = Path.Combine(root, "app"), UseShellExecute = false }); }

    // ---- uninstall ---------------------------------------------------------------------------------------

    // A running program cannot delete itself, so a copy in the temporary folder does the work.
    static int StartUninstallCopy(string[] args)
    {
        string root = Path.GetDirectoryName(Me.Location);
        string dir = Path.Combine(Path.GetTempPath(), "annoymous-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string copy = Path.Combine(dir, "Uninstall.exe");
        File.Copy(Me.Location, copy);
        var p = Process.Start(new ProcessStartInfo(copy, string.Join(" ", args) + " \"/D=" + root + "\"") { UseShellExecute = false, WorkingDirectory = dir });
        if (!args.Any(a => a.Equals("/S", StringComparison.OrdinalIgnoreCase))) return 0;
        return p == null ? 1 : 0;
    }

    public static void Uninstall(string root, bool keepData)
    {
        if (!File.Exists(Path.Combine(root, "Uninstall.exe"))) throw new Exception("Annoymous was not found in this folder.");
        CheckClosed(root);
        Wipe(Path.Combine(root, "app"));
        if (!keepData) Wipe(Path.Combine(root, "UserData"));
        Patient(() => File.Delete(Path.Combine(root, "Uninstall.exe")));
        foreach (string link in new[] { StartMenu, Desktop }) if (shortcuts && PointsTo(link, Exe(root))) File.Delete(link);
        bool registered;
        using (var k = Registry.CurrentUser.OpenSubKey(Key)) registered = k != null && string.Equals(k.GetValue("InstallLocation") as string, root, StringComparison.OrdinalIgnoreCase);
        if (registered) Registry.CurrentUser.DeleteSubKeyTree(Key, false);
        // Only an empty folder goes. Anything else in it belongs to the user.
        if (!Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root);
    }

    // ---- small helpers -------------------------------------------------------------------------------------

    static string StartMenu { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Annoymous.lnk"); } }
    static string Desktop { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Annoymous.lnk"); } }
    static dynamic Link(string file) { return ((dynamic)Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"))).CreateShortcut(file); }
    static void Shortcut(string file, string root)
    {
        dynamic l = Link(file);
        l.TargetPath = Exe(root); l.WorkingDirectory = Path.Combine(root, "app"); l.Description = "Private browser"; l.Save();
    }
    static bool PointsTo(string file, string exe) { return File.Exists(file) && string.Equals((string)Link(file).TargetPath, exe, StringComparison.OrdinalIgnoreCase); }
    static void Wipe(string dir) { if (Directory.Exists(dir)) Patient(() => { if (Directory.Exists(dir)) Directory.Delete(@"\\?\" + dir, true); }); }
    static void TryWipe(string dir) { try { Wipe(dir); } catch { } }
    // Virus scanners hold new files for a moment.
    static void Patient(Action a) { for (int i = 0; ; i++) try { a(); return; } catch (Exception e) { if (i == 20 || !(e is IOException || e is UnauthorizedAccessException)) throw; Thread.Sleep(250); } }
}

class SetupWindow
{
    readonly Window w; readonly bool installing; string folder; Action next; bool busy;
    T Get<T>(string name) where T : class { return (T)w.FindName(name); }
    readonly TextBlock heading, text, path; readonly Button main; readonly CheckBox option; readonly Border bar, track;

    public SetupWindow(bool installing, string dir)
    {
        this.installing = installing; folder = dir;
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("setup.xaml")) w = (Window)XamlReader.Load(s);
        heading = Get<TextBlock>("Heading"); text = Get<TextBlock>("Text"); path = Get<TextBlock>("Folder"); main = Get<Button>("Main"); option = Get<CheckBox>("Option"); bar = Get<Border>("Bar"); track = Get<Border>("Track");
        w.Title = installing ? "Annoymous Setup" : "Uninstall Annoymous";
        Get<Button>("Close").Click += (o, e) => w.Close();
        Get<Grid>("Root").MouseLeftButtonDown += (o, e) => { try { w.DragMove(); } catch (InvalidOperationException) { } };
        w.KeyDown += (o, e) => { if (e.Key == System.Windows.Input.Key.Escape) w.Close(); };
        w.Closing += (o, e) => e.Cancel = busy;
        Get<Button>("Change").Click += (o, e) => PickFolder();
        main.Click += (o, e) => { if (!busy) next(); };
        option.IsChecked = true;
        if (installing) { Say("Install Annoymous", "Your private browser with an ad blocker, separate profiles and an anonymity switch.", "Install"); option.Content = "Add a shortcut to the desktop"; }
        else { Say("Uninstall Annoymous?", "This removes the browser from this PC.", "Uninstall"); option.Content = "Keep my profiles and logins"; option.Unchecked += (o, e) => text.Text = "This also deletes every profile, login and bookmark. It cannot be undone."; option.Checked += (o, e) => text.Text = "This removes the browser from this PC."; Get<Border>("Where").Visibility = Visibility.Collapsed; }
        ShowFolder();
        next = Work;
    }
    public void Run() { new Application().Run(w); }

    void Say(string h, string t, string button) { heading.Text = h; text.Text = t; main.Content = button; main.Visibility = button == null ? Visibility.Hidden : Visibility.Visible; }
    void ShowFolder() { path.Text = folder; path.ToolTip = folder; }
    void PickFolder()
    {
        using (var d = new System.Windows.Forms.FolderBrowserDialog { Description = "Where should Annoymous go?" })
            if (d.ShowDialog() == System.Windows.Forms.DialogResult.OK) { folder = Setup.Choose(d.SelectedPath); ShowFolder(); }
    }

    void Work()
    {
        busy = true;
        bool tick = option.IsChecked == true; int shown = -1;
        Get<StackPanel>("Options").Visibility = Visibility.Collapsed; track.Visibility = installing ? Visibility.Visible : Visibility.Collapsed; Get<Button>("Close").Visibility = Visibility.Hidden;
        Say(installing ? "Installing" : "Uninstalling", "This takes a moment.", null);
        new Thread(() =>
        {
            string error = null;
            try
            {
                if (installing) Setup.Install(folder, tick, p => { int now = (int)(p * 200); if (now != shown) { shown = now; w.Dispatcher.BeginInvoke((Action)(() => bar.Width = track.ActualWidth * p)); } });
                else Setup.Uninstall(folder, tick);
            }
            catch (Exception e) { error = e.Message; }
            w.Dispatcher.BeginInvoke((Action)(() => Done(error, tick)));
        }) { IsBackground = true }.Start();
    }

    void Done(string error, bool tick)
    {
        busy = false;
        track.Visibility = Visibility.Collapsed; Get<Button>("Close").Visibility = Visibility.Visible;
        if (error != null)
        {
            Get<StackPanel>("Options").Visibility = Visibility.Visible;
            Say("That did not work", error, "Try again"); next = Work;
        }
        else if (installing) { Say("Annoymous is ready", "You can also find it in the Start menu.", "Open Annoymous"); next = () => { Setup.Launch(folder); w.Close(); }; }
        else { Say("Annoymous is removed", tick ? "Your profiles and logins are still in " + Path.Combine(folder, "UserData") + ". Install to the same folder to use them again." : "Your profiles and logins are deleted too.", "Close"); next = w.Close; }
        main.Focus();
    }
}
