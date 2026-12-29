//! Process tree containment (Windows Job Object with KILL_ON_JOB_CLOSE; Unix process group -pgid),
//! priority class, and parent PID watching.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriorityClass {
    Normal,
    BelowNormal,
    Idle,
}

impl PriorityClass {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "normal" => Ok(Self::Normal),
            "below-normal" | "belownormal" | "below_normal" => Ok(Self::BelowNormal),
            "idle" => Ok(Self::Idle),
            other => Err(format!(
                "invalid --priority '{other}', expected normal|below-normal|idle"
            )),
        }
    }
}

#[cfg(windows)]
mod platform_impl {
    use super::PriorityClass;
    use std::ffi::c_void;
    use std::io;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};

    type Handle = *mut c_void;

    const JOB_OBJECT_BASIC_UI_RESTRICTIONS_CLASS: u32 = 4;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    pub const JOB_OBJECT_UILIMIT_READCLIPBOARD: u32 = 0x0000_0002;
    pub const JOB_OBJECT_UILIMIT_WRITECLIPBOARD: u32 = 0x0000_0004;
    pub const JOB_OBJECT_UILIMIT_GLOBALATOMS: u32 = 0x0000_0020;
    pub const JOB_OBJECT_UILIMIT_DESKTOP: u32 = 0x0000_0040;
    pub const JOB_OBJECT_UILIMIT_EXITWINDOWS: u32 = 0x0000_0080;
    pub const SANDBOX_UI_RESTRICTION_FLAGS: u32 = JOB_OBJECT_UILIMIT_DESKTOP
        | JOB_OBJECT_UILIMIT_READCLIPBOARD
        | JOB_OBJECT_UILIMIT_WRITECLIPBOARD
        | JOB_OBJECT_UILIMIT_EXITWINDOWS
        | JOB_OBJECT_UILIMIT_GLOBALATOMS;
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectBasicUiRestrictions {
        pub ui_restrictions_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(
            job: Handle,
            info_class: u32,
            info: *const c_void,
            info_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn TerminateJobObject(job: Handle, exit_code: u32) -> i32;
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> Handle;
        fn GetExitCodeProcess(process: Handle, exit_code: *mut u32) -> i32;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    pub struct JobObject {
        handle: Handle,
    }

    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    impl JobObject {
        pub fn new() -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let status = unsafe {
                SetInformationJobObject(
                    handle,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&info as *const JobObjectExtendedLimitInformation).cast(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                )
            };
            if status == 0 {
                let last_error = io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(last_error);
            }
            Ok(Self { handle })
        }

        pub fn assign(&self, child: &Child) -> io::Result<()> {
            let status = unsafe { AssignProcessToJobObject(self.handle, child.as_raw_handle()) };
            if status == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }

        pub fn apply_ui_restrictions(&self) -> io::Result<()> {
            let restrictions = JobObjectBasicUiRestrictions {
                ui_restrictions_class: SANDBOX_UI_RESTRICTION_FLAGS,
            };
            let status = unsafe {
                SetInformationJobObject(
                    self.handle,
                    JOB_OBJECT_BASIC_UI_RESTRICTIONS_CLASS,
                    (&restrictions as *const JobObjectBasicUiRestrictions).cast(),
                    std::mem::size_of::<JobObjectBasicUiRestrictions>() as u32,
                )
            };
            if status == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }

        pub fn terminate(&self, exit_code: u32) -> bool {
            !self.handle.is_null() && unsafe { TerminateJobObject(self.handle, exit_code) } != 0
        }

        pub fn mark_exited(&self) {}
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { CloseHandle(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }

    pub fn prepare_command(command: &mut Command, priority: PriorityClass) {
        let flags = match priority {
            PriorityClass::Normal => 0,
            PriorityClass::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS,
            PriorityClass::Idle => IDLE_PRIORITY_CLASS,
        };
        if flags != 0 {
            command.creation_flags(flags);
        }
    }

    pub fn wait_for_parent_exit(parent_pid: u32) {
        let process =
            unsafe { OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, parent_pid) };
        if process.is_null() {
            return;
        }
        let mut exit_code: u32 = 0;
        let query_status = unsafe { GetExitCodeProcess(process, &mut exit_code) };
        if query_status != 0 && exit_code == STILL_ACTIVE {
            unsafe { WaitForSingleObject(process, INFINITE) };
        }
        unsafe { CloseHandle(process) };
    }

    #[cfg(all(test, target_arch = "x86_64"))]
    pub fn extended_limit_info_size() -> usize {
        std::mem::size_of::<JobObjectExtendedLimitInformation>()
    }

    #[cfg(all(test, target_arch = "x86_64"))]
    pub fn basic_ui_restrictions_info_size() -> usize {
        std::mem::size_of::<JobObjectBasicUiRestrictions>()
    }
}

#[cfg(unix)]
mod platform_impl {
    use super::PriorityClass;
    use std::io;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    pub struct JobObject {
        group_pid: AtomicU32,
    }

    impl JobObject {
        pub fn new() -> io::Result<Self> {
            Ok(Self {
                group_pid: AtomicU32::new(0),
            })
        }

        pub fn assign(&self, child: &Child) -> io::Result<()> {
            self.group_pid.store(child.id(), Ordering::SeqCst);
            Ok(())
        }

        pub fn apply_ui_restrictions(&self) -> io::Result<()> {
            Ok(())
        }

        pub fn terminate(&self, _exit_code: u32) -> bool {
            let pid = self.group_pid.swap(0, Ordering::SeqCst);
            if pid == 0 {
                return false;
            }
            let process_group = -(pid as libc::pid_t);
            let sent_term = unsafe { libc::kill(process_group, libc::SIGTERM) };
            std::thread::sleep(Duration::from_millis(50));
            let sent_kill = unsafe { libc::kill(process_group, libc::SIGKILL) };
            sent_term == 0 || sent_kill == 0
        }

        pub fn mark_exited(&self) {
            self.group_pid.store(0, Ordering::SeqCst);
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            let _ = self.terminate(1);
        }
    }

    pub fn prepare_command(command: &mut Command, priority: PriorityClass) {
        command.process_group(0);
        let nice_value = match priority {
            PriorityClass::Normal => None,
            PriorityClass::BelowNormal => Some(10),
            PriorityClass::Idle => Some(19),
        };
        if let Some(target_nice) = nice_value {
            unsafe {
                command.pre_exec(move || {
                    let result = libc::setpriority(libc::PRIO_PROCESS, 0, target_nice);
                    if result == 0 {
                        Ok(())
                    } else {
                        Ok(())
                    }
                });
            }
        }
    }

    fn process_is_alive(pid: u32) -> bool {
        let kill_result = unsafe { libc::kill(pid as libc::pid_t, 0) };
        kill_result == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    pub fn wait_for_parent_exit(parent_pid: u32) {
        let initial_parent = unsafe { libc::getppid() as u32 };
        if initial_parent == parent_pid {
            while unsafe { libc::getppid() as u32 } == parent_pid {
                std::thread::sleep(Duration::from_millis(250));
            }
            return;
        }
        while process_is_alive(parent_pid) {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
}

pub use platform_impl::{prepare_command, wait_for_parent_exit, JobObject};

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod tests {
    use super::platform_impl::{
        basic_ui_restrictions_info_size, extended_limit_info_size, SANDBOX_UI_RESTRICTION_FLAGS,
    };
    use super::JobObject;

    #[test]
    fn job_object_extended_limit_struct_size_matches_win64() {
        assert_eq!(extended_limit_info_size(), 144);
    }

    #[test]
    fn job_object_ui_restrictions_match_win64_and_apply_cleanly() {
        assert_eq!(basic_ui_restrictions_info_size(), 4);
        assert_eq!(SANDBOX_UI_RESTRICTION_FLAGS, 0x0000_00E6);
        let job = JobObject::new().expect("create job object");
        job.apply_ui_restrictions()
            .expect("apply basic UI restrictions to fresh job object");
    }
}
