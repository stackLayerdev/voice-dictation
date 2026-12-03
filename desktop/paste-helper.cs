using System;
using System.Runtime.InteropServices;
using System.Threading;

class PasteHelper {
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public uint type;
        public INPUTUNION U;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int vKey);

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const ushort VK_SHIFT = 0x10;
    const ushort VK_CONTROL = 0x11;
    const ushort VK_MENU = 0x12;
    const ushort VK_LSHIFT = 0xA0;
    const ushort VK_RSHIFT = 0xA1;
    const ushort VK_LCONTROL = 0xA2;
    const ushort VK_RCONTROL = 0xA3;
    const ushort VK_LMENU = 0xA4;
    const ushort VK_RMENU = 0xA5;
    const ushort VK_V = 0x56;

    static INPUT MakeKey(ushort vk, bool keyUp) {
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.U.ki = new KEYBDINPUT {
            wVk = vk,
            wScan = 0,
            dwFlags = keyUp ? KEYEVENTF_KEYUP : 0u,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        return inp;
    }

    [STAThread]
    static void Main(string[] args) {
        // Wait briefly for user to release shortcut modifiers if triggered via hotkey
        for (int i = 0; i < 15; i++) {
            bool modHeld = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0
                        || (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0
                        || (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
            if (!modHeld) break;
            Thread.Sleep(25);
        }

        Thread.Sleep(30);
        INPUT[] inputs = new INPUT[] {
            MakeKey(VK_LSHIFT, true),
            MakeKey(VK_RSHIFT, true),
            MakeKey(VK_LMENU, true),
            MakeKey(VK_RMENU, true),
            MakeKey(VK_LCONTROL, false),
            MakeKey(VK_V, false),
            MakeKey(VK_V, true),
            MakeKey(VK_LCONTROL, true),
            MakeKey(VK_RCONTROL, true)
        };
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
}
