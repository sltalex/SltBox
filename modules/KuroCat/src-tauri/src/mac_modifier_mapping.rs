use std::collections::HashMap;

/// The standard keyboard-page sources exposed in macOS Modifier Keys.
pub(crate) fn is_remappable_modifier(usage: u32) -> bool {
    matches!(usage, 0x39 | 0xe0 | 0xe2..=0xe4 | 0xe6..=0xe7)
}

/// Raw modifier presses keep their resolved destination until key-up, including
/// if macOS settings change while the physical key is held.
#[derive(Default)]
pub(crate) struct ModifierPresses {
    held: HashMap<(u32, u32), u32>,
}

impl ModifierPresses {
    pub(crate) fn resolve(
        &mut self,
        device: u32,
        usage: u32,
        pressed: bool,
        lookup: impl FnOnce() -> u32,
    ) -> u32 {
        // Only the sources exposed in macOS Modifier Keys that can reach the
        // standard USB keyboard page. Leave other HID input on its fast path.
        if !is_remappable_modifier(usage) {
            return usage;
        }
        let key = (device, usage);
        if pressed {
            *self.held.entry(key).or_insert_with(lookup)
        } else {
            self.held.remove(&key).unwrap_or(usage)
        }
    }

    pub(crate) fn remove_device(&mut self, device: u32) {
        self.held.retain(|(owner, _), _| *owner != device);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_each_keyboard_and_modifier_independently() {
        let mut presses = ModifierPresses::default();
        assert_eq!(presses.resolve(1, 0xe2, true, || 0xe3), 0xe3);
        assert_eq!(presses.resolve(1, 0xe3, true, || 0xe2), 0xe2);
        assert_eq!(presses.resolve(2, 0xe2, true, || 0xe2), 0xe2);
        assert_eq!(presses.resolve(1, 0xe2, false, || unreachable!()), 0xe3);
        assert_eq!(presses.resolve(1, 0xe3, false, || unreachable!()), 0xe2);
        assert_eq!(presses.resolve(2, 0xe2, false, || unreachable!()), 0xe2);
    }

    #[test]
    fn caps_lock_press_and_release_both_use_escape() {
        let mut presses = ModifierPresses::default();
        assert_eq!(presses.resolve(1, 0x39, true, || 0x29), 0x29);
        assert_eq!(presses.resolve(1, 0x39, true, || unreachable!()), 0x29);
        assert_eq!(presses.resolve(1, 0x39, false, || unreachable!()), 0x29);
        assert_eq!(presses.resolve(1, 0x39, true, || 0x39), 0x39);
    }

    #[test]
    fn keeps_unmapped_input_and_clears_removed_keyboard_state() {
        let mut presses = ModifierPresses::default();
        assert_eq!(presses.resolve(1, 0x04, true, || unreachable!()), 0x04);
        assert_eq!(presses.resolve(1, 0x29, true, || unreachable!()), 0x29);
        assert_eq!(presses.resolve(1, 0xe6, true, || 0), 0);
        assert_eq!(presses.resolve(1, 0xe6, false, || unreachable!()), 0);
        assert_eq!(presses.resolve(1, 0xe7, true, || 0xe6), 0xe6);
        presses.remove_device(1);
        assert_eq!(presses.resolve(1, 0xe7, true, || 0xe7), 0xe7);
    }
}
