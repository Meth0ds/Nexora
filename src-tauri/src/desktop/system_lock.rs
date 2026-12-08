#[cfg(any(target_os = "windows", target_os = "macos"))]
use super::AppState;
use tauri::AppHandle;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use tauri::Manager;

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn request(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.security.request_system_lock();
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2::{define_class, msg_send, rc::Retained, sel, AnyThread, DefinedClass};
    use objc2_app_kit::{
        NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceSessionDidResignActiveNotification,
        NSWorkspaceWillSleepNotification,
    };
    use objc2_foundation::{
        NSDistributedNotificationCenter, NSNotification, NSNotificationSuspensionBehavior,
        NSObject, NSString,
    };
    use std::cell::OnceCell;

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "NexoraSystemLockObserver"]
        #[ivars = AppHandle]
        struct Observer;

        impl Observer {
            #[unsafe(method(nexoraSystemLock:))]
            fn on_system_lock(&self, _notification: &NSNotification) {
                request(self.ivars());
            }
        }
    );

    thread_local! {
        // NSNotificationCenter does not retain selector-based observers.
        static OBSERVER: OnceCell<Retained<Observer>> = const { OnceCell::new() };
    }

    pub(super) fn install(app: &AppHandle) {
        OBSERVER.with(|slot| {
            slot.get_or_init(|| {
                // Setup runs on the main thread, which receives the workspace notifications.
                let observer: Retained<Observer> =
                    unsafe { msg_send![super(Observer::alloc().set_ivars(app.clone())), init] };
                let selector = sel!(nexoraSystemLock:);
                let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
                unsafe {
                    for name in [
                        NSWorkspaceWillSleepNotification,
                        NSWorkspaceDidWakeNotification,
                        NSWorkspaceSessionDidResignActiveNotification,
                    ] {
                        workspace.addObserver_selector_name_object(
                            &observer,
                            selector,
                            Some(name),
                            None,
                        );
                    }
                    // A locked screen in the same login session is a separate system event.
                    NSDistributedNotificationCenter::defaultCenter()
                        .addObserver_selector_name_object_suspensionBehavior(
                            &observer,
                            selector,
                            Some(&NSString::from_str("com.apple.screenIsLocked")),
                            None,
                            NSNotificationSuspensionBehavior::DeliverImmediately,
                        );
                }
                observer
            });
        });
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::RemoteDesktop::{
            WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
            NOTIFY_FOR_THIS_SESSION,
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, WM_NCDESTROY, WM_POWERBROADCAST,
                WM_WTSSESSION_CHANGE, WTS_CONSOLE_DISCONNECT, WTS_REMOTE_DISCONNECT,
                WTS_SESSION_LOCK,
            },
        },
    };

    unsafe extern "system" fn dispatch(
        window: HWND,
        message: u32,
        event: WPARAM,
        detail: LPARAM,
        subclass: usize,
        context: usize,
    ) -> LRESULT {
        let lock = match message {
            WM_WTSSESSION_CHANGE => matches!(
                event as u32,
                WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
            ),
            WM_POWERBROADCAST => matches!(event as u32, PBT_APMSUSPEND | PBT_APMRESUMEAUTOMATIC),
            _ => false,
        };
        if lock {
            // The subclass owns this AppHandle until WM_NCDESTROY.
            request(unsafe { &*(context as *const AppHandle) });
        }
        if message == WM_NCDESTROY {
            unsafe {
                WTSUnRegisterSessionNotification(window);
                RemoveWindowSubclass(window, Some(dispatch), subclass);
                drop(Box::from_raw(context as *mut AppHandle));
            }
        }
        unsafe { DefSubclassProc(window, message, event, detail) }
    }

    pub(super) fn install(app: &AppHandle) {
        let Some(window) = app
            .get_webview_window("main")
            .and_then(|window| window.hwnd().ok())
        else {
            eprintln!("Nexora: no se pudo observar el bloqueo de la sesión de Windows.");
            return;
        };
        let window = window.0 as HWND;
        let handle = Box::into_raw(Box::new(app.clone()));
        // Window callbacks and their destruction run on the setup thread.
        unsafe {
            if SetWindowSubclass(window, Some(dispatch), 1, handle as usize) == 0 {
                drop(Box::from_raw(handle));
                eprintln!("Nexora: no se pudo observar el bloqueo ni la suspensión de Windows.");
                return;
            }
            if WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) == 0 {
                eprintln!("Nexora: no se pudo observar el bloqueo de la sesión de Windows.");
            }
        }
    }
}

pub(super) fn install(_app: &AppHandle) {
    #[cfg(target_os = "macos")]
    macos::install(_app);
    #[cfg(target_os = "windows")]
    windows::install(_app);
}
