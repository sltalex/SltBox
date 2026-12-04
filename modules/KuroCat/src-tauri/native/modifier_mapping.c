#include <IOKit/IOKitLib.h>
#include <IOKit/hid/IOHIDDevice.h>
#include <stdint.h>

#define KEYBOARD_PAGE 7
#define HID_KEY(page, usage) (((uint64_t)(page) << 32) | (usage))

static bool dictionary_number(CFDictionaryRef dictionary, CFStringRef key, uint64_t *out) {
    CFTypeRef value = CFDictionaryGetValue(dictionary, key);
    int64_t number;
    if (!value || CFGetTypeID(value) != CFNumberGetTypeID() ||
        !CFNumberGetValue(value, kCFNumberSInt64Type, &number)) {
        return false;
    }
    *out = (uint64_t)number;
    return true;
}

// The System Settings mapping lives on the keyboard's event service, a child
// of the raw IOHIDDevice in the IOService plane. Do not use a global mapping:
// two connected keyboards can assign different meanings to the same usage.
uint32_t kurocat_mapped_modifier_usage(io_service_t service, uint32_t usage) {
    if (!service) {
        return usage;
    }
    CFTypeRef properties = IORegistryEntrySearchCFProperty(
        service, kIOServicePlane, CFSTR("HIDEventServiceProperties"),
        kCFAllocatorDefault, kIORegistryIterateRecursively);
    if (!properties) {
        return usage;
    }

    uint32_t result = usage;
    if (CFGetTypeID(properties) == CFDictionaryGetTypeID()) {
        CFTypeRef pairs = CFDictionaryGetValue(properties, CFSTR("HIDKeyboardModifierMappingPairs"));
        if (pairs && CFGetTypeID(pairs) == CFArrayGetTypeID()) {
            for (CFIndex i = 0; i < CFArrayGetCount(pairs); i++) {
                CFTypeRef pair = CFArrayGetValueAtIndex(pairs, i);
                uint64_t source, destination;
                if (!pair || CFGetTypeID(pair) != CFDictionaryGetTypeID() ||
                    !dictionary_number(pair, CFSTR("HIDKeyboardModifierMappingSrc"), &source) ||
                    source != HID_KEY(KEYBOARD_PAGE, usage) ||
                    !dictionary_number(pair, CFSTR("HIDKeyboardModifierMappingDst"), &destination)) {
                    continue;
                }
                // Use exactly one hop: Command and Option may map to each other.
                // A disabled key or a non-keyboard destination has no raw keycap.
                result = (destination >> 32) == KEYBOARD_PAGE ? (uint32_t)destination : 0;
                break;
            }
        }
    }
    CFRelease(properties);
    return result;
}
