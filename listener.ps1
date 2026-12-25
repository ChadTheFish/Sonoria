# Streams what this computer is playing to standard output: the sample rate first, then 16-bit mono sound.
# Nothing is saved. server.js runs this only while the Sonoria page is open.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.IO; using System.Runtime.InteropServices; using System.Threading;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceList {}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDeviceList { void EnumAudioEndpoints(int flow, int mask, out IntPtr list); void GetDefaultAudioEndpoint(int flow, int role, out IDevice device); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDevice {
  void Activate(ref Guid id, int context, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object result);
  void OpenPropertyStore(int access, out IntPtr store); void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient {
  void Initialize(int mode, int flags, long duration, long period, IntPtr format, IntPtr session);
  void GetBufferSize(out uint frames); void GetStreamLatency(out long latency); void GetCurrentPadding(out uint frames);
  void IsFormatSupported(int mode, IntPtr format, IntPtr closest); void GetMixFormat(out IntPtr format);
  void GetDevicePeriod(out long normal, out long minimum); void Start(); void Stop(); void Reset(); void SetEventHandle(IntPtr handle);
  void GetService(ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}
[ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ICapture {
  void GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong position, out ulong time);
  void ReleaseBuffer(uint frames); void GetNextPacketSize(out uint frames);
}
public static class Listener {
  static IDevice Speakers(out string id) {
    IDevice device; ((IDeviceList)new DeviceList()).GetDefaultAudioEndpoint(0, 1, out device); device.GetId(out id); return device;
  }
  public static void Run() {
    string id; IDevice device = Speakers(out id);
    Guid clientId = typeof(IAudioClient).GUID, captureId = typeof(ICapture).GUID;
    object found; device.Activate(ref clientId, 23, IntPtr.Zero, out found);
    IAudioClient client = (IAudioClient)found;
    IntPtr format; client.GetMixFormat(out format);
    int channels = Marshal.ReadInt16(format, 2), rate = Marshal.ReadInt32(format, 4), bits = Marshal.ReadInt16(format, 14);
    if (bits != 32) throw new Exception("Unexpected sound format: " + bits + " bits");
    client.Initialize(0, 0x20000, 2000000, 0, format, IntPtr.Zero);   // 0x20000: hear what the speakers play
    client.GetService(ref captureId, out found);
    ICapture capture = (ICapture)found;
    Stream output = Console.OpenStandardOutput();
    output.Write(BitConverter.GetBytes(rate), 0, 4); output.Flush();
    client.Start();
    int quiet = 0, checks = 0;
    while (true) {
      Thread.Sleep(10);
      uint waiting; capture.GetNextPacketSize(out waiting);
      if (waiting == 0 && ++quiet >= 5) { output.Write(new byte[rate / 20 * 2], 0, rate / 20 * 2); output.Flush(); quiet = 0; }
      while (waiting > 0) {
        quiet = 0;
        IntPtr data; uint frames, flags; ulong position, time;
        capture.GetBuffer(out data, out frames, out flags, out position, out time);
        float[] sound = new float[frames * channels]; byte[] mono = new byte[frames * 2];
        if ((flags & 2) == 0) Marshal.Copy(data, sound, 0, sound.Length);
        capture.ReleaseBuffer(frames);
        for (int i = 0; i < frames; i++) {
          float sum = 0; for (int c = 0; c < channels; c++) sum += sound[i * channels + c];
          short value = (short)(Math.Max(-1f, Math.Min(1f, sum / Math.Min(channels, 2))) * 32767);
          mono[i * 2] = (byte)value; mono[i * 2 + 1] = (byte)(value >> 8);
        }
        output.Write(mono, 0, mono.Length); output.Flush();
        capture.GetNextPacketSize(out waiting);
      }
      // Finish when the sound moves to other speakers or headphones. server.js then starts again on those.
      if (++checks % 150 == 0) { string current; Speakers(out current); if (current != id) return; }
    }
  }
}
"@
[Listener]::Run()