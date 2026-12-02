using System;
using System.Windows.Forms;

namespace BichiPond
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length != 3 || !args[0].StartsWith("DeskBox.MoYu.", StringComparison.Ordinal) || !int.TryParse(args[1], out int parent)) return;
            PondPage.DataDirectory = System.IO.Path.GetFullPath(args[2]);
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            System.Threading.SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
            Application.Run(new PondApp(args[0], parent));
        }
    }
}
