//! Narrow native boundary for the local Windows Task Scheduler.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, SCHED_E_TASK_NOT_RUNNING},
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize,
            },
            TaskScheduler::{
                IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TASK_CREATE,
                TASK_LOGON_INTERACTIVE_TOKEN, TASK_STATE_RUNNING, TaskScheduler,
            },
            Variant::VARIANT,
        },
    },
    core::{BSTR, HRESULT, Interface},
};

#[derive(Serialize, Deserialize)]
pub(super) struct WorkerTask {
    #[serde(default)]
    pub(super) search_path: Option<String>,
    pub(super) source: String,
    pub(super) sid: String,
    pub(super) executable: String,
    pub(super) arguments: String,
}

/// Quote one literal argument using CommandLineToArgvW backslash/quote rules.
pub(super) fn quote_argument(value: &str) -> String {
    let mut output = String::from("\"");
    let mut slashes = 0;
    for c in value.chars() {
        if c == '\\' {
            slashes += 1;
            continue;
        }
        if c == '"' {
            output.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
        } else {
            output.extend(std::iter::repeat_n('\\', slashes));
        }
        output.push(c);
        slashes = 0;
    }
    output.extend(std::iter::repeat_n('\\', slashes * 2));
    output.push('"');
    output
}
fn xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
impl WorkerTask {
    fn xml(&self) -> String {
        format!(
            r#"<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<RegistrationInfo><Source>{}</Source><Description>Independent Agent Chat conversation worker</Description></RegistrationInfo>
<Principals><Principal id="Owner"><UserId>{}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>
<Actions Context="Owner"><Exec><Command>{}</Command><Arguments>{}</Arguments></Exec></Actions></Task>"#,
            xml(&self.source),
            xml(&self.sid),
            xml(&self.executable),
            xml(&self.arguments)
        )
    }
}

struct Apartment;
impl Drop for Apartment {
    #[expect(
        unsafe_code,
        reason = "balances successful initialization on this blocking thread"
    )]
    fn drop(&mut self) {
        // SAFETY: with_folder constructs this guard after successful CoInitializeEx.
        unsafe { CoUninitialize() }
    }
}
#[expect(
    unsafe_code,
    reason = "open the local task scheduler in a thread-scoped COM apartment"
)]
fn with_folder<T>(op: impl FnOnce(&ITaskFolder) -> Result<T>) -> Result<T> {
    // SAFETY: no reserved pointer. The thread stays synchronous and the guard
    // is dropped only after the COM interfaces have been released.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let _apartment = Apartment;
    // SAFETY: a local coclass is requested by its documented scheduler interface.
    let service: ITaskService =
        unsafe { CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER) }?;
    let empty = VARIANT::default();
    // SAFETY: VT_EMPTY selects the local computer and the caller's token.
    unsafe { service.Connect(&empty, &empty, &empty, &empty) }?;
    // SAFETY: the BSTR is owned throughout this synchronous call.
    let root = unsafe { service.GetFolder(&BSTR::from("\\")) }?;
    op(&root)
}
#[expect(
    unsafe_code,
    reason = "verify the registered task's source and exact executable action"
)]
fn existing(root: &ITaskFolder, name: &BSTR, spec: &WorkerTask) -> Result<Option<IRegisteredTask>> {
    // SAFETY: root and name are valid for the duration of the call.
    let task = match unsafe { root.GetTask(name) } {
        Ok(task) => task,
        Err(error) if error.code() == HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0) => {
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };
    let (mut source, mut path, mut args) = (BSTR::new(), BSTR::new(), BSTR::new());
    // SAFETY: owned COM results are scoped to this apartment. The getter outputs
    // point to initialized, writable BSTR slots. Task Scheduler indexes from one.
    unsafe {
        let definition = task.Definition()?;
        definition.RegistrationInfo()?.Source(&mut source)?;
        let actions = definition.Actions()?;
        let mut count = 0;
        actions.Count(&mut count)?;
        ensure!(
            count == 1,
            "worker task has an unexpected number of actions"
        );
        let action: IExecAction = actions.get_Item(1)?.cast()?;
        action.Path(&mut path)?;
        action.Arguments(&mut args)?;
    }
    ensure!(
        source == spec.source.as_str()
            && path == spec.executable.as_str()
            && args == spec.arguments.as_str(),
        "refusing to alter a task with different registration or program arguments"
    );
    Ok(Some(task))
}
#[expect(unsafe_code, reason = "register and start an on-demand per-user task")]
pub(super) fn start(name: &str, spec: &WorkerTask) -> Result<()> {
    with_folder(|root| {
        let name = BSTR::from(name);
        let empty = VARIANT::default();
        let task = if let Some(task) = existing(root, &name, spec)? {
            task
        } else {
            // SAFETY: all BSTRs/VARIANTs outlive the synchronous call. CREATE
            // fails on collisions. No password or elevated logon is requested.
            unsafe {
                root.RegisterTask(
                    &name,
                    &BSTR::from(spec.xml()),
                    TASK_CREATE.0,
                    &VARIANT::from(spec.sid.as_str()),
                    &empty,
                    TASK_LOGON_INTERACTIVE_TOKEN,
                    &empty,
                )
            }
            .context("register current-user chat worker")?
        };
        // SAFETY: local, identity-checked task; VT_EMPTY supplies no parameters.
        unsafe {
            if task.State()? != TASK_STATE_RUNNING {
                task.Run(&empty).context("start current-user chat worker")?;
            }
        }
        Ok(())
    })
}
#[expect(unsafe_code, reason = "stop and remove only the verified worker task")]
pub(super) fn remove(name: &str, spec: &WorkerTask) -> Result<()> {
    with_folder(|root| {
        let name = BSTR::from(name);
        let Some(task) = existing(root, &name, spec)? else {
            return Ok(());
        };
        // SAFETY: verified task and folder from this thread's COM apartment.
        // Disable first, preventing an already scheduled failure retry.
        unsafe {
            task.SetEnabled(false.into())?;
            if let Err(error) = task.Stop(0)
                && error.code() != SCHED_E_TASK_NOT_RUNNING
            {
                return Err(error.into());
            }
            root.DeleteTask(&name, 0)?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arguments_and_xml_preserve_literal_paths() {
        assert_eq!(quote_argument(r#"a b\c"#), r#""a b\c""#);
        assert_eq!(quote_argument(r#"a\"b"#), r#""a\\\"b""#);
        assert_eq!(quote_argument(r#"a\"#), r#""a\\""#);
        assert_eq!(xml("A & B < C"), "A &amp; B &lt; C");
    }
}
