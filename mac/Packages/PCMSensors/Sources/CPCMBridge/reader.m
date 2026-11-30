// Built by Hari - MIT License
// Apple Silicon HID temperature reader. Written fresh for pcm-mac-helper (not copied from Stats: Stats' version of this
// file says it is based on MenuMeters, which is GPL-2.0; see docs/THIRD-PARTY-MAC.md). It uses the same private
// IOHIDEventSystemClient API that Stats, MenuMeters and freedomtan/sensors use; the prototypes are in bridge.h.

#import <Foundation/Foundation.h>
#import "include/bridge.h"

static IOHIDEventSystemClientRef gClient = NULL;

NSDictionary* AppleSiliconSensors(int32_t page, int32_t usage, int32_t type) {
    @synchronized ([NSProcessInfo processInfo]) {
        if (gClient == NULL) {
            gClient = IOHIDEventSystemClientCreate(kCFAllocatorDefault);
            if (gClient == NULL) { return @{}; }
        }
        NSDictionary *matching = @{ @"PrimaryUsagePage": @(page), @"PrimaryUsage": @(usage) };
        IOHIDEventSystemClientSetMatching(gClient, (__bridge CFDictionaryRef)matching);

        CFArrayRef services = IOHIDEventSystemClientCopyServices(gClient);
        if (services == NULL) { return @{}; }

        NSMutableDictionary *result = [NSMutableDictionary dictionary];
        for (CFIndex i = 0; i < CFArrayGetCount(services); i++) {
            IOHIDServiceClientRef service = (IOHIDServiceClientRef)CFArrayGetValueAtIndex(services, i);
            CFTypeRef product = IOHIDServiceClientCopyProperty(service, CFSTR("Product"));
            NSString *name = nil;
            if (product != NULL) {
                if (CFGetTypeID(product) == CFStringGetTypeID()) {
                    name = (__bridge NSString *)product;
                }
            }

            IOHIDEventRef event = IOHIDServiceClientCopyEvent(service, type, 0, 0);
            if (event != NULL) {
                if (name != nil) {
                    double value = IOHIDEventGetFloatValue(event, IOHIDEventFieldBase(type));
                    result[name] = @(value);
                }
                CFRelease(event);
            }
            if (product != NULL) { CFRelease(product); }
        }
        CFRelease(services);
        return result;
    }
}

void AppleSiliconSensorsReset(void) {
    @synchronized ([NSProcessInfo processInfo]) {
        if (gClient != NULL) {
            CFRelease(gClient);
            gClient = NULL;
        }
    }
}
