//! iOS only: how the person tilts the iPhone, which the Agents' eyes follow.
//!
//! CoreMotion's device motion needs no permission, unlike the web view's own
//! `deviceorientation`, which asks. The page gets a lean, never the readings:
//! how far the phone is from the way it has been held these last seconds, so
//! any hold is the middle and the eyes come back to rest.

/// Readings a second.
const RATE: f64 = 30.0;
/// How long a new way of holding the phone takes to become the middle.
const SETTLE_SECONDS: f64 = 2.5;
/// A lean is full at about 20 degrees.
const GAIN: f64 = 3.0;
/// A smaller change is not worth telling the page.
const STEP: f64 = 0.02;

/// Turns gravity along the screen (right, up) into a lean (right, down),
/// each from -1 to 1 and no longer than 1 together.
#[derive(Default)]
struct Lean {
    middle: Option<[f64; 2]>,
    told: [f64; 2],
}

impl Lean {
    /// The lean to tell the page, or none while it barely changed.
    fn read(&mut self, right: f64, up: f64) -> Option<[f64; 2]> {
        let middle = self.middle.get_or_insert([right, up]);
        let mut lean = [(right - middle[0]) * GAIN, (middle[1] - up) * GAIN];
        let length = lean[0].hypot(lean[1]).max(1.0);
        lean = lean.map(|part| part / length);
        let share = 1.0 / (RATE * SETTLE_SECONDS);
        middle[0] += (right - middle[0]) * share;
        middle[1] += (up - middle[1]) * share;
        if (lean[0] - self.told[0]).hypot(lean[1] - self.told[1]) < STEP {
            return None;
        }
        self.told = lean;
        Some(lean)
    }
}

#[cfg(target_os = "ios")]
pub use commands::*;

#[cfg(target_os = "ios")]
mod commands {
    use std::cell::RefCell;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2_core_motion::{CMDeviceMotion, CMMotionManager};
    use objc2_foundation::{NSError, NSOperationQueue};
    use tauri::{ipc::Channel, AppHandle, Runtime};

    use super::{Lean, RATE};

    thread_local! {
        /// The one motion manager, on the main thread, while the page listens.
        static MANAGER: RefCell<Option<Retained<CMMotionManager>>> = const { RefCell::new(None) };
    }

    fn stop() {
        if let Some(manager) = MANAGER.with(|slot| slot.borrow_mut().take()) {
            // SAFETY: a documented method with no arguments.
            unsafe { manager.stopDeviceMotionUpdates() };
        }
    }

    /// Tells `on_lean` how the phone leans until `tilt_stop`.
    #[tauri::command]
    pub fn tilt_start<R: Runtime>(
        app: AppHandle<R>,
        on_lean: Channel<[f64; 2]>,
    ) -> Result<(), String> {
        app.run_on_main_thread(move || {
            stop();
            let lean = RefCell::new(Lean::default());
            let handler = RcBlock::new(move |motion: *mut CMDeviceMotion, _error: *mut NSError| {
                // SAFETY: CoreMotion passes a live motion, or null on an error.
                let Some(motion) = (unsafe { motion.as_ref() }) else {
                    return;
                };
                // SAFETY: a documented property.
                let gravity = unsafe { motion.gravity() };
                if let Some(lean) = lean.borrow_mut().read(gravity.x, gravity.y) {
                    let _ = on_lean.send(lean);
                }
            });
            // SAFETY: documented methods; the manager copies the block, and the
            // main queue runs it on this thread.
            unsafe {
                let manager = CMMotionManager::new();
                if !manager.isDeviceMotionAvailable() {
                    return;
                }
                manager.setDeviceMotionUpdateInterval(1.0 / RATE);
                manager.startDeviceMotionUpdatesToQueue_withHandler(
                    &NSOperationQueue::mainQueue(),
                    RcBlock::as_ptr(&handler),
                );
                MANAGER.with(|slot| *slot.borrow_mut() = Some(manager));
            }
        })
        .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn tilt_stop<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
        app.run_on_main_thread(stop).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leans_with_the_phone_and_settles_in_the_new_hold() {
        let mut lean = Lean::default();
        assert_eq!(lean.read(0.0, -0.7), None, "any first hold is the middle");
        let [right, down] = lean.read(0.2, -0.9).expect("a tilt is told");
        assert!(right > 0.4 && down > 0.4, "{right} {down}");
        let [right, down] = lean.read(-1.0, -0.7).expect("a tilt is told");
        assert!(right < -0.9 && right.hypot(down) <= 1.0 + 1e-9);

        let mut last = [right, down];
        for _ in 0..(RATE * SETTLE_SECONDS * 6.0) as usize {
            last = lean.read(-1.0, -0.7).unwrap_or(last);
        }
        assert!(last[0].hypot(last[1]) < 0.05, "still leaning: {last:?}");
        assert_eq!(lean.read(-1.0, -0.7), None, "a still phone says nothing");
    }
}
