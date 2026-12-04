use crate::Launch;
use std::ffi::c_void;
use std::fs::{metadata, File};
use std::io::{Read, Write};
use std::mem::{size_of, zeroed};
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::thread;

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT,
    INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    BuildTrusteeWithSidW, ConvertStringSidToSidW, GetNamedSecurityInfoW, SetEntriesInAclW,
    SetNamedSecurityInfoW, EXPLICIT_ACCESS_W, GRANT_ACCESS, SE_FILE_OBJECT, TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{
    FreeSid, ACL, DACL_SECURITY_INFORMATION, PSID, SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES,
    SID_AND_ATTRIBUTES,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
};
use windows_sys::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_BASIC_LIMIT_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateMutexW, CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ReleaseMutex, ResumeThread, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

const WAIT_FAILED: u32 = 0xFFFF_FFFF;
// `FILE_GENERIC_WRITE` permits changing file contents but deliberately omits
// the standard DELETE right. A writable MCP grant must also permit a process
// to remove files it creates (npm atomically promotes cache downloads by
// deleting temporary files), while staying confined to the granted directory.
const GENERIC_READ_WRITE_DELETE: u32 = FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE;
const APP_CONTAINER_INTERNET_CLIENT_SID: &str = "S-1-15-3-1";
const APP_CONTAINER_NAME: &str = "Nexy.McpSandbox";
const WAIT_OBJECT_0: u32 = 0;
const WAIT_ABANDONED: u32 = 0x80;
const HRESULT_FILE_NOT_FOUND: i32 = 0x8007_0002u32 as i32;

fn fail(message: impl AsRef<str>) -> ! {
    eprintln!("mcp-sandbox: Windows sandbox: {}", message.as_ref());
    std::process::exit(2);
}

fn wide(value: &str) -> Vec<u16> {
    if value.contains('\0') {
        fail("launch data contains an embedded NUL");
    }
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn last_error(context: &str) -> ! {
    fail(format!("{context} (Win32 error {})", unsafe {
        GetLastError()
    }))
}

fn quote_arg(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_owned();
    }
    if !value.chars().any(|c| c.is_whitespace() || c == '"') {
        return value.to_owned();
    }
    let mut result = String::from("\"");
    let mut slashes = 0;
    for character in value.chars() {
        match character {
            '\\' => slashes += 1,
            '"' => {
                result.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
                result.push('"');
                slashes = 0;
            }
            _ => {
                result.extend(std::iter::repeat_n('\\', slashes));
                result.push(character);
                slashes = 0;
            }
        }
    }
    result.extend(std::iter::repeat_n('\\', slashes * 2));
    result.push('"');
    result
}

fn environment_block(launch: &Launch) -> Vec<u16> {
    let mut entries: Vec<_> = launch.env.iter().collect();
    entries.sort_by(|left, right| left.0.cmp(right.0));
    let mut block = Vec::new();
    for (key, value) in entries {
        if key.contains('=') || key.contains('\0') || value.contains('\0') {
            fail("launch environment contains an invalid key or value");
        }
        block.extend(format!("{key}={value}").encode_utf16());
        block.push(0);
    }
    block.push(0);
    block
}

fn resolve_command(launch: &Launch) -> (String, bool) {
    let command = Path::new(&launch.command);
    let explicit = command.is_absolute() || command.components().count() > 1;
    let candidates = if explicit {
        vec![command.to_path_buf()]
    } else {
        let path_value = launch
            .env
            .get("Path")
            .or_else(|| launch.env.get("PATH"))
            .cloned()
            .unwrap_or_default();
        let extensions = launch
            .env
            .get("PATHEXT")
            .cloned()
            .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_owned());
        let mut extensions: Vec<String> = extensions
            .split(';')
            .map(|value| value.to_ascii_lowercase())
            .collect();
        if command.extension().is_some() {
            extensions = vec![String::new()];
        }
        path_value
            .split(';')
            .flat_map(|directory| {
                extensions.iter().map(move |extension| {
                    PathBuf::from(directory).join(format!("{}{}", launch.command, extension))
                })
            })
            .collect()
    };
    let executable = candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| {
            fail(format!(
                "could not resolve MCP command '{}' through PATH",
                launch.command
            ))
        });
    let executable = std::fs::canonicalize(executable)
        .unwrap_or_else(|_| fail("could not canonicalize the MCP executable"));
    let wrapper = executable
        .extension()
        .map(|value| {
            let extension = value.to_string_lossy().to_ascii_lowercase();
            extension == "cmd" || extension == "bat"
        })
        .unwrap_or(false);
    (executable.to_string_lossy().into_owned(), wrapper)
}

fn command_line(launch: &Launch, executable: &str, wrapper: bool) -> Vec<u16> {
    let mut command = if wrapper {
        let comspec = launch
            .env
            .get("ComSpec")
            .or_else(|| launch.env.get("COMSPEC"))
            .cloned()
            .unwrap_or_else(|| "C:\\Windows\\System32\\cmd.exe".to_owned());
        let mut script = quote_arg(executable);
        for argument in &launch.args {
            script.push(' ');
            script.push_str(&quote_arg(argument));
        }
        format!("{} /d /s /c {}", quote_arg(&comspec), quote_arg(&script))
    } else {
        quote_arg(executable)
    };
    if !wrapper {
        for argument in &launch.args {
            command.push(' ');
            command.push_str(&quote_arg(argument));
        }
    }
    wide(&command)
}

struct AppContainer {
    sid: PSID,
    capability_sid: PSID,
}

impl AppContainer {
    fn create(network_allowed: bool) -> Self {
        let _lock = ProfileCreationLock::acquire();
        let name = wide(APP_CONTAINER_NAME);
        let display = wide("Nexy MCP server");
        let description = wide("Short-lived isolated MCP server");
        let mut sid: PSID = null_mut();
        let result = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                display.as_ptr(),
                description.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        };
        if result < 0 || sid.is_null() {
            // The profile is Nexy-owned and stable. A second helper (or an
            // upgrade) derives the existing SID instead of treating
            // ERROR_ALREADY_EXISTS as a generic connection failure.
            let derive =
                unsafe { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) };
            if derive < 0 || sid.is_null() {
                fail(format!("AppContainer profile creation failed (create HRESULT 0x{:08x}, derive HRESULT 0x{:08x})", result as u32, derive as u32));
            }
        }

        let capability_sid = if network_allowed {
            let capability_name = wide(APP_CONTAINER_INTERNET_CLIENT_SID);
            let mut capability: PSID = null_mut();
            if unsafe { ConvertStringSidToSidW(capability_name.as_ptr(), &mut capability) } == 0 {
                unsafe {
                    FreeSid(sid);
                }
                fail("could not create the Windows internetClient capability SID");
            }
            capability
        } else {
            null_mut()
        };
        Self {
            sid,
            capability_sid,
        }
    }
}

impl Drop for AppContainer {
    fn drop(&mut self) {
        unsafe {
            if !self.capability_sid.is_null() {
                LocalFree(self.capability_sid as *mut c_void);
            }
            if !self.sid.is_null() {
                FreeSid(self.sid);
            }
        }
    }
}

struct ProfileCreationLock(HANDLE);

impl ProfileCreationLock {
    fn acquire() -> Self {
        let name = wide("Local\\Nexy.McpSandbox.ProfileCreation");
        let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
        if handle.is_null() {
            last_error("could not create AppContainer profile lock");
        }
        let wait = unsafe { WaitForSingleObject(handle, 10_000) };
        if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
            unsafe {
                CloseHandle(handle);
            }
            fail(format!(
                "could not acquire AppContainer profile lock (wait result {wait})"
            ));
        }
        Self(handle)
    }
}

impl Drop for ProfileCreationLock {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.0);
            CloseHandle(self.0);
        }
    }
}

struct DaclGrant {
    path: Vec<u16>,
    security_descriptor: *mut c_void,
    old_dacl: *mut ACL,
    new_dacl: *mut ACL,
}

impl DaclGrant {
    fn apply(path: &Path, sid: PSID, access: u32, inherit: bool) -> Result<Self, String> {
        let path_text = path.to_string_lossy();
        let path_w = wide(&path_text);
        let mut security_descriptor: *mut c_void = null_mut();
        let mut old_dacl: *mut ACL = null_mut();
        let result = unsafe {
            GetNamedSecurityInfoW(
                path_w.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut old_dacl,
                null_mut(),
                &mut security_descriptor,
            )
        };
        if result != 0 {
            return Err(format!(
                "could not read ACL for {} (error {result})",
                path_text
            ));
        }

        let mut trustee = TRUSTEE_W::default();
        unsafe {
            BuildTrusteeWithSidW(&mut trustee, sid);
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: access,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: if inherit { 3 } else { 0 }, // CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE
            Trustee: trustee,
        };
        let mut new_dacl: *mut ACL = null_mut();
        let result = unsafe { SetEntriesInAclW(1, &entry, old_dacl, &mut new_dacl) };
        if result != 0 {
            unsafe {
                LocalFree(security_descriptor);
            }
            return Err(format!(
                "could not construct ACL for {} (error {result})",
                path_text
            ));
        }
        let result = unsafe {
            SetNamedSecurityInfoW(
                path_w.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null_mut(),
            )
        };
        if result != 0 {
            unsafe {
                LocalFree(new_dacl as *mut c_void);
                LocalFree(security_descriptor);
            }
            return Err(format!(
                "could not grant AppContainer access to {} (error {result})",
                path_text
            ));
        }
        Ok(Self {
            path: path_w,
            security_descriptor,
            old_dacl,
            new_dacl,
        })
    }
}

impl Drop for DaclGrant {
    fn drop(&mut self) {
        unsafe {
            // Restore the exact original DACL, then release both ACL buffers returned by
            // the Windows security APIs. If restoration fails, the helper reports it rather
            // than silently leaving a temporary AppContainer grant behind.
            let result = SetNamedSecurityInfoW(
                self.path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                self.old_dacl,
                null_mut(),
            );
            if result != 0 {
                eprintln!(
                    "mcp-sandbox: could not restore a temporary filesystem ACL (error {result})"
                );
            }
            LocalFree(self.new_dacl as *mut c_void);
            LocalFree(self.security_descriptor);
        }
    }
}

pub(crate) fn repair_profile() -> i32 {
    let _lock = ProfileCreationLock::acquire();
    let name = wide(APP_CONTAINER_NAME);
    let result = unsafe { DeleteAppContainerProfile(name.as_ptr()) };
    // A missing profile is already repaired. Windows reports it as a failing
    // HRESULT, so preserve its exact value for actionable desktop diagnostics.
    if result < 0 && result != HRESULT_FILE_NOT_FOUND {
        eprintln!("mcp-sandbox: Windows sandbox: could not repair AppContainer profile (HRESULT 0x{:08x})", result as u32);
        return 2;
    }
    0
}

fn grant_paths(launch: &Launch, executable: &str, app: &AppContainer) -> Vec<DaclGrant> {
    let command_path = PathBuf::from(executable);
    let command_parent = command_path
        .parent()
        .filter(|path| !path.as_os_str().is_empty());
    let mut paths: Vec<(PathBuf, u32, bool)> = Vec::new();
    if let Some(parent) = command_parent {
        paths.push((
            parent.to_path_buf(),
            FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
            true,
        ));
    }
    // Parent inheritance is needed by runtimes that load adjacent DLLs, while
    // the explicit file grant also covers existing files whose ACLs disable
    // inheritance.
    paths.push((
        command_path,
        FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
        false,
    ));
    if let Some(cwd) = &launch.cwd {
        paths.push((PathBuf::from(cwd), GENERIC_READ_WRITE_DELETE, true));
    }
    for grant in &launch.profile.filesystem {
        let path = PathBuf::from(&grant.path);
        let access = if grant.access == "read-write" {
            GENERIC_READ_WRITE_DELETE
        } else {
            FILE_GENERIC_READ | FILE_GENERIC_EXECUTE
        };
        let is_directory = metadata(&path).map(|value| value.is_dir()).unwrap_or(false);
        paths.push((path, access, is_directory));
    }
    let mut grants = Vec::new();
    for (path, access, inherit) in paths {
        let canonical = std::fs::canonicalize(&path).unwrap_or_else(|_| {
            fail(format!(
                "filesystem path does not exist: {}",
                path.display()
            ))
        });
        match DaclGrant::apply(&canonical, app.sid, access, inherit) {
            Ok(grant) => grants.push(grant),
            Err(error) => {
                drop(grants);
                fail(error);
            }
        }
    }
    grants
}

fn set_inheritable(handle: HANDLE) {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return;
    }
    if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
        last_error("could not make a standard handle inheritable");
    }
}

fn diagnostic_pipe() -> (HANDLE, HANDLE) {
    let mut read_pipe: HANDLE = null_mut();
    let mut write_pipe: HANDLE = null_mut();
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    if unsafe { CreatePipe(&mut read_pipe, &mut write_pipe, &attributes, 0) } == 0 {
        last_error("could not create the MCP diagnostic pipe");
    }
    if unsafe { SetHandleInformation(read_pipe, HANDLE_FLAG_INHERIT, 0) } == 0 {
        unsafe {
            CloseHandle(read_pipe);
            CloseHandle(write_pipe);
        }
        last_error("could not protect the MCP diagnostic pipe");
    }
    (read_pipe, write_pipe)
}

/// Nexy's bundled Playwright server must launch Chromium, whose Windows launch
/// protocol requires IPC objects that an AppContainer cannot create.  The
/// descriptor is constructed only by the desktop's managed-runtime factory;
/// arbitrary MCP configurations have `managedRuntime` removed before they
/// reach the helper.  Keep this exception narrow: the server still runs in a
/// kill-on-close Job Object with the fixed managed-runtime process and memory
/// limits, and Chromium retains its own browser sandbox.
fn runs_outside_app_container(launch: &Launch) -> bool {
    launch.profile.managed_runtime.as_deref() == Some("playwright")
}

fn run_inner(launch: &Launch) -> Result<u32, String> {
    let outside_app_container = runs_outside_app_container(launch);
    let app = if outside_app_container {
        None
    } else {
        Some(AppContainer::create(launch.profile.network == "allowed"))
    };
    let (executable, wrapper) = resolve_command(launch);
    // Only AppContainer processes need temporary ACL grants. The managed
    // runtime executes as Nexy and is limited by the Job Object below.
    let _grants = app
        .as_ref()
        .map(|app| grant_paths(launch, &executable, app));
    let (diagnostic_read, diagnostic_write) = diagnostic_pipe();
    let stdin = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
    let stdout = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    set_inheritable(stdin);
    set_inheritable(stdout);

    let mut capabilities = Vec::new();
    if let Some(app) = app.as_ref() {
        if !app.capability_sid.is_null() {
            capabilities.push(SID_AND_ATTRIBUTES {
                Sid: app.capability_sid,
                Attributes: 4,
            }); // SE_GROUP_ENABLED
        }
    }
    let security_capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: app.as_ref().map_or(null_mut(), |app| app.sid),
        Capabilities: if capabilities.is_empty() {
            null_mut()
        } else {
            capabilities.as_mut_ptr()
        },
        CapabilityCount: capabilities.len() as u32,
        Reserved: 0,
    };

    let (_attribute_storage, attribute_list) = if app.is_some() {
        let mut attribute_size = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attribute_size);
        }
        if attribute_size == 0 {
            return Err("could not size the AppContainer process attribute list".to_owned());
        }
        let mut storage = vec![0u8; attribute_size];
        let attribute_list = storage.as_mut_ptr() as *mut c_void;
        if unsafe { InitializeProcThreadAttributeList(attribute_list, 1, 0, &mut attribute_size) }
            == 0
        {
            return Err("could not initialize the AppContainer process attribute list".to_owned());
        }
        if unsafe {
            UpdateProcThreadAttribute(
                attribute_list,
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                &security_capabilities as *const _ as *const c_void,
                size_of::<SECURITY_CAPABILITIES>(),
                null_mut(),
                null(),
            )
        } == 0
        {
            unsafe {
                DeleteProcThreadAttributeList(attribute_list);
            }
            return Err("could not attach the AppContainer security capabilities".to_owned());
        }
        (Some(storage), attribute_list)
    } else {
        (None, null_mut())
    };

    let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = stdin;
    startup.StartupInfo.hStdOutput = stdout;
    startup.StartupInfo.hStdError = diagnostic_write;
    startup.lpAttributeList = attribute_list;
    let mut process_info: PROCESS_INFORMATION = unsafe { zeroed() };
    let mut command_line = command_line(launch, &executable, wrapper);
    let current_directory = launch.cwd.as_ref().map(|value| wide(value));
    let mut environment = environment_block(launch);
    let creation_flags = CREATE_SUSPENDED
        | CREATE_UNICODE_ENVIRONMENT
        | if app.is_some() {
            EXTENDED_STARTUPINFO_PRESENT
        } else {
            0
        };
    let created = unsafe {
        CreateProcessW(
            null(),
            command_line.as_mut_ptr(),
            null(),
            null(),
            1,
            creation_flags,
            environment.as_mut_ptr() as *const c_void,
            current_directory
                .as_ref()
                .map_or(null(), |value| value.as_ptr()),
            &startup.StartupInfo,
            &mut process_info,
        )
    };
    // Cleanup APIs can replace the thread's last error. Capture launch failure
    // before closing handles or deleting the process attribute list.
    let launch_error = if created == 0 { unsafe { GetLastError() } } else { 0 };
    unsafe {
        if !attribute_list.is_null() {
            DeleteProcThreadAttributeList(attribute_list);
        }
        CloseHandle(diagnostic_write);
    }
    if created == 0 {
        unsafe {
            CloseHandle(diagnostic_read);
        }
        return Err(format!(
            "could not create the {} process (Win32 error {launch_error}; executable: {executable}; cwd: {})",
            if outside_app_container { "managed runtime" } else { "AppContainer" },
            launch.cwd.as_deref().unwrap_or("<inherited>")
        ));
    }

    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
    limits.BasicLimitInformation = JOBOBJECT_BASIC_LIMIT_INFORMATION {
        LimitFlags: JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_JOB_MEMORY
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        // .cmd/.bat launchers need one infrastructure process (cmd.exe). The
        // limit still prevents the launched server from creating any process
        // when childProcesses is blocked.
        ActiveProcessLimit: launch.profile.max_processes as u32 + u32::from(wrapper),
        ..unsafe { zeroed() }
    };
    limits.JobMemoryLimit = (launch.profile.memory_limit_mib as usize) * 1024 * 1024;
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        unsafe {
            CloseHandle(process_info.hThread);
            CloseHandle(process_info.hProcess);
            CloseHandle(diagnostic_read);
        }
        return Err(format!(
            "could not create the MCP Job Object (Win32 error {})",
            unsafe { GetLastError() }
        ));
    }
    if unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    } == 0
        || unsafe { AssignProcessToJobObject(job, process_info.hProcess) } == 0
    {
        unsafe {
            CloseHandle(job);
            CloseHandle(process_info.hThread);
            CloseHandle(process_info.hProcess);
            CloseHandle(diagnostic_read);
        }
        return Err(format!(
            "could not apply MCP Job Object limits (Win32 error {})",
            unsafe { GetLastError() }
        ));
    }
    if unsafe { ResumeThread(process_info.hThread) } == u32::MAX {
        unsafe {
            CloseHandle(job);
            CloseHandle(process_info.hThread);
            CloseHandle(process_info.hProcess);
            CloseHandle(diagnostic_read);
        }
        return Err("could not resume the sandboxed MCP process".to_owned());
    }
    unsafe {
        CloseHandle(process_info.hThread);
    }

    let max_diagnostics = launch.profile.max_diagnostic_bytes;
    let diagnostic_read = diagnostic_read as usize;
    let diagnostics = thread::spawn(move || {
        let file = unsafe { File::from_raw_handle(diagnostic_read as *mut _) };
        let mut bytes = Vec::new();
        file.take((max_diagnostics + 1) as u64)
            .read_to_end(&mut bytes)
            .ok();
        bytes.truncate(max_diagnostics);
        bytes
    });
    let wait_status = unsafe { WaitForSingleObject(process_info.hProcess, INFINITE) };
    let mut exit_code = 1u32;
    if wait_status == WAIT_FAILED
        || unsafe { GetExitCodeProcess(process_info.hProcess, &mut exit_code) } == 0
    {
        exit_code = 1;
    }
    unsafe {
        CloseHandle(process_info.hProcess);
        CloseHandle(job);
    }
    if let Ok(bytes) = diagnostics.join() {
        if !bytes.is_empty() {
            let _ = std::io::stderr().write_all(&bytes);
        }
    }
    Ok(exit_code)
}

pub(crate) fn run(launch: &Launch) -> i32 {
    match run_inner(launch) {
        Ok(code) => code as i32,
        Err(error) => fail(error),
    }
}

#[cfg(test)]
mod tests {
    use super::{runs_outside_app_container, GENERIC_READ_WRITE_DELETE};
    use crate::{Launch, Profile};
    use std::collections::BTreeMap;
    use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_GENERIC_READ, FILE_GENERIC_WRITE};

    fn launch(managed_runtime: Option<&str>) -> Launch {
        Launch {
            command: "node.exe".to_owned(),
            args: Vec::new(),
            cwd: None,
            env: BTreeMap::new(),
            profile: Profile {
                network: "allowed".to_owned(),
                child_processes: "allowed".to_owned(),
                filesystem: Vec::new(),
                memory_limit_mib: 1024,
                max_processes: 16,
                max_diagnostic_bytes: 65_536,
                managed_runtime: managed_runtime.map(str::to_owned),
            },
        }
    }

    #[test]
    fn only_the_managed_playwright_descriptor_bypasses_app_container() {
        assert!(runs_outside_app_container(&launch(Some("playwright"))));
        assert!(!runs_outside_app_container(&launch(None)));
        assert!(!runs_outside_app_container(&launch(Some(
            "unknown-runtime"
        ))));
    }

    #[test]
    fn writable_grants_include_file_deletion() {
        // npm's content-addressable cache deletes temporary downloads after
        // promotion. FILE_GENERIC_WRITE alone intentionally lacks DELETE.
        assert_ne!(GENERIC_READ_WRITE_DELETE & DELETE, 0);
        assert_ne!(GENERIC_READ_WRITE_DELETE & FILE_GENERIC_READ, 0);
        assert_ne!(GENERIC_READ_WRITE_DELETE & FILE_GENERIC_WRITE, 0);
    }
}
