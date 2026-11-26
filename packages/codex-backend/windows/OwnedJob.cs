using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
using System.ComponentModel;

// The Node owner waits for READY before spawning the CLI. This closes the race
// between creating an app-server and bringing its descendants under ownership.
public static class RadarOwnedJob {
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Extended {
        public Limits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long UserTime, KernelTime, PeriodUser, PeriodKernel;
        public uint Faults, TotalProcesses, Active, Terminated;
    }
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr OpenJobObject(uint rights,bool inherit,string name);
    [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int which,ref Extended limits,int size);
    [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int which,out Accounting value,int size,IntPtr length);
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
    [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public static void Monitor(int pid,string receipt) {
        IntPtr job=CreateJobObject(IntPtr.Zero,JobName(receipt));
        Check(job!=IntPtr.Zero);
        try {
            Extended limits=new Extended();
            limits.Basic.Flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(Extended))));
            IntPtr process=OpenProcess(0x0101,false,pid); // SET_QUOTA | TERMINATE
            Check(process!=IntPtr.Zero);
            try { Check(AssignProcessToJobObject(job,process)); } finally { CloseHandle(process); }
            if(!String.IsNullOrEmpty(receipt))File.WriteAllText(receipt+".armed",pid.ToString());
            Console.WriteLine("READY"); Console.Out.Flush();
            try { Console.ReadLine(); } // an orderly controller closes its input
            catch (IOException) { } // abrupt death can break the pipe instead of returning EOF
            Check(TerminateJobObject(job,1));
            for(int i=0;i<500;i++) {
                Accounting accounting;
                Check(QueryInformationJobObject(job,1,out accounting,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
                if(accounting.Active==0) {
                    if(!String.IsNullOrEmpty(receipt))File.WriteAllText(receipt,pid.ToString());
                    Console.WriteLine("STOPPED");return;
                }
                Thread.Sleep(20);
            }
            throw new TimeoutException("Owned processes still active");
        } finally { CloseHandle(job); }
    }
    static string JobName(string receipt) {
        return String.IsNullOrEmpty(receipt)?null:@"Global\Radar-"+Path.GetFileNameWithoutExtension(receipt);
    }
    // A killed controller can also lose the monitor's final filesystem acknowledgement.
    // The named object survives while it has handles or associated processes.
    public static bool Empty(string receipt) {
        IntPtr job=OpenJobObject(4,false,JobName(receipt)); // JOB_OBJECT_QUERY
        if(job==IntPtr.Zero) {
            int code=Marshal.GetLastWin32Error();
            if(code==2)return true;
            throw new Win32Exception(code);
        }
        try {
            Accounting value;
            Check(QueryInformationJobObject(job,1,out value,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
            return value.Active==0;
        } finally { CloseHandle(job); }
    }
}
